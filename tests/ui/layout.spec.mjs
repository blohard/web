import { test, expect, author, stranger, card, deferred, routeNames } from './host.mjs'
import { frames, watchLayout, expectStable } from './layout-watch.mjs'

async function wallet(page, { delayed = false, connected = true } = {}) {
  await page.addInitScript(({ accounts, delayed }) => {
    const ready = delayed ? new Promise(resolve => { window.finishAccounts = () => resolve(accounts) }) : accounts
    window.ethereum = { on() {}, removeListener() {}, async request({ method }) {
      if (method === 'eth_accounts') return ready
      if (method === 'eth_chainId') return '0x14a34'
      if (method === 'eth_blockNumber') return '0x100'
      throw Object.assign(new Error(`unsupported wallet method ${method}`), { code: 4200 })
    } }
  }, { accounts: connected ? [author] : [], delayed })
}

async function sidebarStartup(page, host, connected) {
  host.post(1, 'A thread')
  await wallet(page, { delayed: true, connected })
  const statusReady = deferred(), keysReady = deferred(), market = host.chain.contract
  await page.route('**/api/status', async route => {
    const status = await (await host.answer(route.request())).json()
    status.notice = 'A notice below the links'
    status.keyrings = [{ chain: host.chain.id, market, start_block: 0 }]
    await statusReady.promise
    await route.fulfill({ json: status })
  })
  await page.route('**/keyring/*', async route => {
    await keysReady.promise
    await route.fulfill({ json: { market, active: true, holding: [], holders: [], truncated: { holding: false, holders: false } } })
  })
  await page.route('**/keyring/*/trades?*', route => route.fulfill({ json: {
    market, active: true, items: [], next: null, truncated: false, checkpoint: host.at.checkpoint,
  } }))
  await page.route('**/keyring/*/balances?*', route => route.fulfill({ json: {
    market, view: 'holding', active: false, own_balance: 0, total: 0, entries: [], next: null, checkpoint: host.at.checkpoint,
  } }))
  return { statusReady, keysReady }
}

for (const width of [1100, 390]) test.describe(`layout at ${width}px`, () => {
  test.use({ viewport: { width, height: 900 } })

  test('a context label ends its connector at the text while visible parents stay joined', async ({ page, host }) => {
    host.post(1, 'An earlier post', { who: stranger })
    host.post(2, 'The visible parent', { who: stranger, parent: 1 })
    host.post(3, 'The followed reply', { parent: 2 })
    await page.goto('/')
    const label = page.locator('.conversation-context').filter({ hasText: /^in reply to .* #1$/ })
    await expect(label).toBeVisible()
    await expect(card(page, 2)).toBeVisible()
    await expect(card(page, 3)).toBeVisible()
    const elbow = await label.evaluate(node => {
      const css = getComputedStyle(node, '::before'), bounds = node.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(node)
      const text = range.getClientRects()[0]
      return { style: css.borderTopStyle, stroke: parseFloat(css.borderTopWidth),
        top: bounds.top + node.clientTop + parseFloat(css.top),
        right: bounds.left + parseFloat(css.left) + parseFloat(css.width),
        textLeft: text.left, textTop: text.top, textBottom: text.bottom }
    })
    expect(elbow.style).toBe('dashed')
    expect(elbow.stroke).toBe(2)
    expect(elbow.top).toBeGreaterThan(elbow.textTop)
    expect(elbow.top).toBeLessThan(elbow.textBottom)
    expect(elbow.textLeft - elbow.right).toBeGreaterThan(3)
    expect(elbow.textLeft - elbow.right).toBeLessThan(12)
    const straight = card(page, 3).locator('.avatar-col .line.up')
    await expect(straight).toHaveCSS('border-top-width', '0px')
    await expect(straight).toHaveCSS('border-left-style', 'dashed')
    await page.screenshot({ path: test.info().outputPath('reply-context.png') })
  })

  for (const [w, h] of [[800, 100], [40, 400]]) test(`pictures fit their proportions (${w}x${h}) before the feed appears`, async ({ page, host }) => {
    const png = await page.evaluate(([w, h]) => {
      const canvas = document.createElement('canvas')
      canvas.width = w; canvas.height = h
      canvas.getContext('2d').fillRect(0, 0, w, h)
      return canvas.toDataURL('image/png').split(',')[1]
    }, [w, h])
    const hash = host.record(Buffer.concat([Buffer.from('version/1 image/png\n'), Buffer.from(png, 'base64')]))
    host.post(1, `A picture\n![test picture](record:${hash})`)
    const started = deferred(), release = deferred()
    await page.route(`**/api/content/${hash}*`, async route => {
      started.resolve(); await release.promise; await route.fallback()
    })
    try {
      await page.goto('/')
      await started.promise
      const finish = await watchLayout(page, [1])
      await frames(page)
      await expect(card(page, 1)).not.toBeVisible()
      release.resolve()
      const img = card(page, 1).locator('.rec-image-stage img')
      await expect(img).toBeVisible()
      await expect.poll(() => img.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true)
      const image = await img.boundingBox()
      const stage = await card(page, 1).locator('.rec-image-stage').boundingBox()
      expect(Math.abs(stage.height - image.height - 2), 'only the border surrounds the image vertically').toBeLessThanOrEqual(1)
      expect(Math.abs(image.width / image.height - w / h), 'the image keeps its proportions').toBeLessThan(0.02)
      expect(image.height).toBeLessThanOrEqual(320)
      if (w > h) expect(image.height).toBeLessThan(150)
      expectStable(await finish(), [1])
    } finally { release.resolve() }
  })

  test('a leading picture fits the post and quote, while long text stays clipped', async ({ page, host }) => {
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 48; canvas.height = 400
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const hash = host.record(Buffer.concat([Buffer.from('version/1 image/png\n'), Buffer.from(png, 'base64')]))
    const picture = `![whale](record:${hash})`
    const original = host.post(1, picture)
    host.post(2, `post://84532/1?commit=${original.commitment}`)
    host.post(3, `Whale\n${picture}\n${'more text\n'.repeat(30)}`)
    host.post(4, `${'intro\n'.repeat(9)}${picture}`)
    await page.goto('/')
    for (const id of [1, 2, 3, 4]) {
      const post = card(page, id)
      const img = post.locator('img.zoomable')
      await expect(img).toBeAttached()
      await img.evaluate(node => node.decode())
      await frames(page)
      const bottom = await img.evaluate(node => {
        const preview = node.closest('.preview')
        return preview.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom
      })
      if (id === 4) expect(bottom).toBeLessThan(0)
      else expect(bottom).toBeGreaterThanOrEqual(0)
      await expect(post.locator('.read-full')).toHaveCount(id >= 3 ? 1 : 0)
    }
  })

  test('notification reply context wraps long URLs inside its column', async ({ page, host }) => {
    const url = `https://basescan.org/tx/0x${'a'.repeat(64)}`
    host.post(1, `Another token burn: ${url}`)
    host.post(2, 'The receipt is the whole point.', { who: stranger, parent: 1 })
    await wallet(page)
    await page.goto('/#/notifications')
    const context = card(page, 2).locator('a.context')
    await expect(context).toContainText(url)
    await expect(context).toBeVisible()
    const geometry = await context.evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node.querySelector('.line'))
      const bounds = node.getBoundingClientRect()
      return { left: bounds.left, right: bounds.right,
        lines: [...range.getClientRects()].map(r => ({ left: r.left, right: r.right, top: r.top })) }
    })
    expect(new Set(geometry.lines.map(r => r.top)).size).toBeGreaterThan(1)
    for (const line of geometry.lines) {
      expect(line.left).toBeGreaterThanOrEqual(geometry.left - 1)
      expect(line.right).toBeLessThanOrEqual(geometry.right + 1)
    }
  })

  test('repeated Home keeps default cards mounted and steady', async ({ page, host }) => {
    host.post(1, 'Conversation with a reply')
    host.post(2, 'A reply with several lines.\n'.repeat(4), { parent: 1 })
    await page.goto('/')
    await expect(card(page, 2)).toContainText('A reply with several lines.')
    await frames(page)
    const original = await card(page, 2).elementHandle()
    const finish = await watchLayout(page, [1, 2])
    for (let i = 0; i < 3; i++) {
      // The brand and the sidebar Home link share the same handler; the brand
      // remains available on phones without expanding the navigation menu.
      await page.locator('a.brand').click()
      await frames(page)
      expect(await original.evaluate(node => node.isConnected)).toBe(true)
    }
    expectStable(await finish(), [1, 2])
  })

  for (const view of ['Home reload', 'profile Posts reload', 'profile Posts paging']) {
    test(`${view} shows one spinner below the ready posts as bodies arrive out of order`, async ({ page, host }) => {
      const paging = view === 'profile Posts paging'
      const posts = Array.from({ length: paging ? 25 : 10 }, (_, i) => host.post(i + 1, `Post ${i + 1}\n`.repeat(6)))
      await page.goto(view === 'Home reload' ? '/' : `/u/84532/${author}`)
      await expect(card(page, paging ? 6 : 1)).toBeVisible()

      const release = deferred(), fail = deferred()
      await page.route(host.individual(posts[3].content_hash), async route => {
        await release.promise
        await route.fallback()
      })
      await page.route(host.individual(posts[1].content_hash), async route => {
        await fail.promise
        await route.fulfill({ status: 404 })
      })
      try {
        const lastRead = page.waitForResponse(response => response.request().postData()?.includes(posts[0].content_hash) || response.url().includes(posts[0].content_hash))
        if (paging) await page.getByRole('button', { name: '[ show more posts ]', exact: true }).click()
        else await page.reload()
        await lastRead
        const spinner = page.locator('.stream-start .spinner:visible')
        await expect(card(page, 5)).toBeVisible()
        await expect(spinner).toHaveCount(1)
        await expect(card(page, 3)).toBeHidden()
        await expect(card(page, 1)).toBeHidden()
        // Scroll to the stationary status element around the rotating spinner.
        await page.locator('.stream-start .loading:visible').scrollIntoViewIfNeeded()
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
        const finish = await watchLayout(page, [5, 4, 3, 2, 1])
        const after = async id => {
          const row = await card(page, id).boundingBox()
          expect((await spinner.boundingBox()).y).toBeGreaterThanOrEqual(row.y + row.height - 1)
        }
        await after(5)

        release.resolve()
        await expect(card(page, 3)).toBeVisible()
        await expect(spinner).toHaveCount(1)
        await expect(card(page, 1)).toBeHidden()
        await after(3)

        fail.resolve()
        await expect(card(page, 2)).toBeVisible()
        await expect(card(page, 1)).toBeVisible()
        await expect(spinner).toHaveCount(0)
        expectStable(await finish(), [5, 4, 3, 2, 1])
      } finally { release.resolve(); fail.resolve() }
    })
  }

  for (const view of ['profile Replies', 'notifications', 'thread', 'discussion widget']) {
    test(`${view} shows one pending post and keeps later posts in order`, async ({ page, host }) => {
      const thread = view === 'thread' || view === 'discussion widget'
      const profile = view === 'profile Replies'
      const ids = [10, 11, 12, 13]
      const order = thread ? ids : [...ids].reverse()
      host.post(1, 'Conversation root')
      const posts = new Map()
      if (profile) for (const id of ids) host.post(id - 8, `Parent ${id}`, { who: stranger })
      for (const id of ids) {
        posts.set(id, host.post(id, `Reply ${id}`, { who: profile ? author : stranger, parent: profile ? id - 8 : 1 }))
      }
      if (view === 'notifications') await wallet(page)
      const path = profile ? `/u/84532/${author}/replies` : view === 'notifications' ? '/#/notifications'
        : view === 'thread' ? '/p/84532/1' : '/embed.html?chain=84532&post=1'
      const [first, slow, later, last] = order
      const waits = [deferred(), deferred()]
      for (const [index, id] of [slow, later].entries()) {
        await page.route(host.individual(posts.get(id).content_hash), async route => {
          await waits[index].promise
          await route.fallback()
        })
      }
      try {
        const lastRead = page.waitForResponse(r => r.request().postData()?.includes(posts.get(last).content_hash) || r.url().includes(posts.get(last).content_hash))
        await page.goto(path)
        await lastRead
        await expect(card(page, first)).toBeVisible()
        const spinners = page.locator(':is(.stream-start, .thread-view, .embed) .spinner:visible')
        await expect(spinners).toHaveCount(1)
        const before = await card(page, first).boundingBox()
        expect((await spinners.boundingBox()).y).toBeGreaterThanOrEqual(before.y + before.height - 1)
        await expect(card(page, last)).toBeHidden()
        const laterRead = page.waitForResponse(r => r.url().includes(posts.get(later).content_hash))
        waits[1].resolve()
        await laterRead
        await frames(page)
        await expect(card(page, later)).toBeHidden()
        await expect(spinners).toHaveCount(1)
        waits[0].resolve()
        for (const id of ids) await expect(card(page, id)).toBeVisible()
        await expect(spinners).toHaveCount(0)
      } finally { for (const wait of waits) wait.resolve() }
    })
  }

  for (const view of ['stream', 'thread']) for (const outcome of ['preview', 'missing preview', 'fallback quote']) {
    test(`a late ${outcome} keeps the ${view} still`, async ({ page, host }) => {
      host.post(1, 'Next post in the stream')
      const fallback = outcome === 'fallback quote' ? ' https://blohard.social/p/84532/1' : ''
      host.post(2, 'Leaderboard\nhttps://example.org/pair' + fallback)
      host.post(3, 'A reply', { parent: 2, who: stranger })
      await page.route('**/api/status', async route => {
        const status = await (await host.answer(route.request())).json()
        status.gateway.link_previews = true
        await route.fulfill({ json: status })
      })
      const started = deferred(), release = deferred()
      await page.route('**/api/link-preview?**', async route => {
        started.resolve()
        await release.promise
        await route.fulfill({ json: { preview: outcome === 'preview' ? {
          title: 'A token pair', description: 'Token / WETH', image: 'https://images.example.org/banner.png',
        } : null } })
      })
      await page.route('**/banner.png', route => route.fulfill({ status: 404 }))
      try {
        await page.goto(view === 'stream' ? '/' : '/p/84532/2')
        await started.promise
        const next = view === 'stream' ? 1 : 3
        const post = card(page, 2)
        await expect(post.locator('.link-preview[aria-busy=true]')).toBeVisible()
        await expect(card(page, next)).toBeVisible()
        const finish = await watchLayout(page, [2, next])
        await frames(page)
        release.resolve()
        if (outcome === 'preview') {
          await expect(post.locator('.link-preview')).toContainText('A token pair')
          await expect(post.locator('.thumbnail')).toContainText('image unavailable')
        } else if (fallback) {
          await expect(post.locator('.quote')).toContainText('Next post in the stream')
        } else {
          const link = post.getByRole('link', { name: /open link/ })
          await expect(link).toBeVisible()
          await expect(link).toHaveAttribute('href', 'https://example.org/pair')
        }
        expectStable(await finish(), [2, next])
      } finally { release.resolve() }
    })
  }

  test('a late author and mention keep the posts below them in place', async ({ page, host }) => {
    host.post(1, 'Next post')
    host.post(2, 'A word here to account://' + stranger + ' and you')
    const release = deferred()
    const name = 'a-long-account-name.base.eth'
    await routeNames(page, async () => {
      await release.promise
      return { name, source: 'basenames', avatar: null }
    })
    try {
      await page.goto('/')
      await expect(card(page, 1)).toBeVisible()
      const finish = await watchLayout(page, [2, 1])
      release.resolve()
      await expect(card(page, 2).locator('.meta .name')).toHaveText(name)
      await expect(card(page, 2).locator('.mention')).toHaveText('@' + name)
      expectStable(await finish(), [2, 1])
    } finally { release.resolve() }
  })

  test('the empty stream reserves the illustration before it loads', async ({ page, host }) => {
    const release = deferred()
    await page.route(/\/assets\/whale(?:-[\w-]+)?\.jpg$/, async route => {
      await release.promise
      await route.continue()
    })
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      const caption = page.locator('.empty p'), picture = page.locator('.empty img')
      await expect(caption).toBeVisible()
      expect(await picture.evaluate(img => img.complete)).toBe(false)
      const before = await caption.boundingBox()
      release.resolve()
      await picture.evaluate(img => img.decode())
      expect((await caption.boundingBox()).y).toBeCloseTo(before.y, 0)
    } finally { release.resolve() }
  })

  for (const slow of [false, true]) test(`thread sidebar groups startup links within one delay (slow keyring=${slow})`, async ({ page, host }) => {
    await page.clock.install({ time: new Date('2026-10-04T12:00:00Z') })
    await page.clock.pauseAt(new Date('2026-10-04T12:00:01Z'))
    const { statusReady, keysReady } = await sidebarStartup(page, host, true)
    const links = page.locator('nav.side a:visible')
    try {
      await page.goto('/p/84532/1')
      if (width === 390) await page.getByRole('button', { name: 'menu' }).click()
      await expect(page.locator('.brand')).toBeVisible()
      await page.clock.runFor(50)
      expect(await links.count()).toBe(0)
      statusReady.resolve()
      await expect(page.locator('nav.side a[href="#/settings/84532"]')).toBeAttached()
      await page.clock.runFor(50)
      expect(await links.count()).toBe(0)
      const readingKeys = page.waitForRequest('**/keyring/*')
      await page.evaluate(() => window.finishAccounts())
      await readingKeys
      await page.clock.runFor(slow ? 199 : 50)
      expect(await links.count()).toBe(0)
      if (slow) {
        await page.clock.runFor(1)
        await expect(links).toHaveText(['home', /following/, 'settings', 'about', 'notifications', 'profile'])
      }
      keysReady.resolve()
      await expect(links).toHaveText(['home', /following/, 'settings', 'about', 'notifications', 'profile', 'keyring'])
      await expect(page.locator('.notice-line')).toBeVisible()
    } finally { statusReady.resolve(); keysReady.resolve() }
  })

  for (const connected of [false, true]) test(`thread sidebar stays put through startup (connected=${connected})`, async ({ page, host }) => {
    const { statusReady, keysReady } = await sidebarStartup(page, host, connected)
    try {
      await page.goto('/p/84532/1')
      if (width === 390) await page.getByRole('button', { name: 'menu' }).click()
      const targets = ['nav.side a[href="/about"]', 'aside.side .notice-line']
      if (connected && width === 390) targets.push('.menu-disconnect')
      await expect(page.locator(targets[0])).toBeVisible()
      await expect(page.locator('nav.side a').filter({ hasText: 'settings' })).toBeHidden()
      // A thread scrolls its post into view. Measure the dropdown relative to the moving phone bar.
      const finish = await watchLayout(page, targets, { anchor: width === 390 ? 'aside.side' : null })
      await frames(page)
      statusReady.resolve()
      await expect(page.locator('nav.side a[href="#/settings/84532"]')).toBeVisible()
      await frames(page)
      await page.evaluate(() => window.finishAccounts())
      if (connected) {
        await expect(page.locator('nav.side a[href="#/notifications"]')).toBeVisible()
        await expect(page.locator('nav.side a').filter({ hasText: 'keyring' })).toBeHidden()
        if (width === 390) await expect(page.locator('.menu-disconnect')).toBeVisible()
      }
      await frames(page)
      keysReady.resolve()
      if (connected) await expect(page.locator('nav.side a[href$="/keyring"]')).toBeVisible()
      await expect(page.locator('.notice-line')).toBeVisible()
      expectStable(await finish(), targets)
    } finally { statusReady.resolve(); keysReady.resolve() }
  })

  for (const connected of [true, false]) test(`a slow wallet check keeps the first post in place (connected=${connected})`, async ({ page, host }) => {
    host.post(1, 'Top post')
    await wallet(page, { delayed: true, connected })
    await page.goto('/')
    await expect(page.locator('.restoring-wallet')).toBeVisible()
    const post = card(page, 1)
    await expect(post).toBeVisible()
    const before = await post.boundingBox()
    await page.evaluate(() => window.finishAccounts())
    await expect(page.locator(connected ? '.composer textarea' : 'main .connect-prompt')).toBeVisible()
    await expect(post).toBeVisible()
    expect(Math.abs((await post.boundingBox()).y - before.y)).toBeLessThanOrEqual(1)
  })

  test('a quoted post finishes loading before Home reveals the posts below it', async ({ page, host }) => {
    const original = host.post(1, 'Quoted body', { who: stranger })
    host.post(2, 'The next post in the stream')
    host.post(3, `See this post\npost://84532/1?commit=${original.commitment}`)
    const started = deferred(), release = deferred()
    await page.route(host.individual(original.content_hash), async route => {
      started.resolve(); await release.promise; await route.fallback()
    })
    try {
      await page.goto('/')
      await started.promise
      const finish = await watchLayout(page, [3, 2])
      await expect(page.getByRole('status').filter({ hasText: 'loading posts…' })).toBeVisible()
      await expect(card(page, 2)).toBeHidden()
      release.resolve()
      await expect(card(page, 3).locator('.quote')).toContainText('Quoted body')
      await expect(card(page, 2)).toBeVisible()
      expectStable(await finish(), [3, 2])
    } finally { release.resolve() }
  })

  test('cold bodies settle before the first visible frame', async ({ page, host }) => {
    host.post(1, 'Conversation')
    const reply = host.post(2, 'Slow reply body.\n'.repeat(5), { parent: 1 })
    const started = deferred(), release = deferred()
    await page.route(host.individual(reply.content_hash), async route => {
      started.resolve(); await release.promise; await route.fallback()
    })
    try {
      await page.goto('/')
      await started.promise
      const finish = await watchLayout(page, [1, 2])
      await frames(page)
      await expect(card(page, 1)).not.toBeVisible()
      release.resolve()
      await expect(card(page, 2)).toContainText('Slow reply body.')
      await expect(card(page, 2)).toBeVisible()
      expectStable(await finish(), [1, 2])
    } finally { release.resolve() }
  })

  for (const navigation of ['tabs', 'Back']) test(`cached ${navigation} return waits for reply checks`, async ({ page, host }) => {
    host.chain.blocklist = { registry: host.chain.contract, list: 'blocked' }
    host.post(1, 'Context from another author', { who: stranger })
    host.post(2, 'Followed reply.\n'.repeat(4), { parent: 1 })
    await page.goto('/')
    await expect(card(page, 2)).toContainText('Followed reply.')
    await expect(card(page, 2)).toBeVisible()
    if (navigation === 'tabs') {
      await page.getByRole('button', { name: '[ everyone ]', exact: true }).click()
      await expect(card(page, 1)).toBeVisible()
    } else {
      await card(page, 2).getByRole('link', { name: 'open post #2', exact: true }).click()
      await expect(page).toHaveURL(/\/p\/84532\/2$/)
      await expect(card(page, 2)).toContainText('Followed reply.')
    }
    const started = deferred(), release = deferred()
    await page.route('**/state', async route => {
      if (route.request().postDataJSON().memberships?.length) {
        started.resolve(); await release.promise
      }
      await route.fallback()
    })
    try {
      if (navigation === 'tabs') await page.getByRole('button', { name: '[ following ]', exact: true }).click()
      else await page.goBack()
      await started.promise
      const finish = await watchLayout(page, [1, 2])
      await frames(page)
      await expect(card(page, 1)).not.toBeVisible()
      release.resolve()
      await expect(card(page, 2)).toContainText('Followed reply.')
      await expect(card(page, 2)).toBeVisible()
      expectStable(await finish(), [1, 2])
    } finally { release.resolve() }
  })

  test('reply expansion reveals slow older and ready newer siblings together', async ({ page, host }) => {
    host.chain.blocklist = { registry: host.chain.contract, list: 'blocked' }
    host.post(1, 'Original')
    host.post(2, 'Parent reply', { parent: 1 })
    host.post(5, 'Older slow answer.\n'.repeat(4), { who: stranger, parent: 2 })
    host.post(6, 'Newer answer.\n'.repeat(3), { parent: 2 })
    await page.goto('/p/84532/2')
    await expect(card(page, 5)).toBeVisible()
    await card(page, 2).getByRole('button', { name: 'hide replies', exact: true }).click()
    await expect(card(page, 6)).toHaveCount(0)
    const started = deferred(), release = deferred()
    await page.route('**/state', async route => {
      if (route.request().postDataJSON().memberships?.length) { started.resolve(); await release.promise }
      await route.fallback()
    })
    try {
      await card(page, 2).getByRole('button', { name: '2 replies', exact: true }).click()
      await started.promise
      const finish = await watchLayout(page, [2, 5, 6], { anchor: 2 })
      await frames(page)
      await expect(card(page, 6)).not.toBeVisible()
      release.resolve()
      await expect(card(page, 5)).toBeVisible()
      await expect(card(page, 6)).toBeVisible()
      expectStable(await finish(), [2, 5, 6])
    } finally { release.resolve() }
  })

  test('Refresh retains visible reply geometry while rechecking gates', async ({ page, host }) => {
    host.chain.blocklist = { registry: host.chain.contract, list: 'blocked' }
    host.post(1, 'Original context', { who: stranger })
    host.post(2, 'Reply already on screen.\n'.repeat(4), { parent: 1 })
    await page.goto('/')
    await expect(card(page, 2)).toContainText('Reply already on screen.')
    await expect(card(page, 2)).toBeVisible()
    host.post(3, 'New post for the refresh cue')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const refresh = page.getByRole('button', { name: /refresh.*new/ })
    await expect(refresh).toBeVisible()
    const started = deferred(), release = deferred()
    await page.route('**/state', async route => {
      if (route.request().postDataJSON().memberships?.length) { started.resolve(); await release.promise }
      await route.fallback()
    })
    try {
      // A new post intentionally moves this pair down. Their geometry relative
      // to one another must not change while the reply's check is pending.
      const finish = await watchLayout(page, [1, 2], { anchor: 1 })
      await refresh.click()
      await started.promise
      await frames(page)
      await expect(card(page, 2)).toContainText('Reply already on screen.')
      release.resolve()
      await expect(card(page, 3)).toBeVisible()
      expectStable(await finish(), [1, 2])
    } finally { release.resolve() }
  })
})

for (const [width, reason] of [[320, 'curated'], [390, 'ens'], [390, null]]) {
  test(`phone reload keeps the first post steady as free posting is checked (${width}px, ${reason ?? 'ineligible'})`, async ({ page, host }) => {
    await page.setViewportSize({ width, height: 840 })
    host.post(1, 'Already in the stream')
    await wallet(page)
    if (reason !== 'ens') {
      await page.route(`**/api/names/${author}`, route => route.fulfill({ json: { name: null, source: null, avatar: null } }))
    }

    const relay = deferred(), eligibility = deferred()
    let reloading = false
    await page.route('**/api/relay/status', async route => {
      if (reloading) await relay.promise
      await route.fulfill({ json: { chains: [{ ...host.chain, name_sponsorship: { ens: true, basenames: true } }] } })
    })
    await page.route('**/eligibility/**', async route => {
      if (reloading) await eligibility.promise
      await route.fulfill({ json: { address: author, eligible: !!reason, reason, posting_available: !!reason, posting_paused_reason: null } })
    })

    const status = page.locator('.home-composer .compose-status')
    const result = !reason ? 'get an ENS' : reason === 'curated' ? 'free via the curated list' : 'free via your ENS name'
    try {
      await page.goto('/')
      await expect(status).toContainText(result)
      await expect(status).not.toContainText('checking free posting')
      reloading = true
      await page.reload()
      await expect(card(page, 1)).toBeVisible()
      const finish = await watchLayout(page, [1])
      relay.resolve()
      await expect(status).toContainText('checking free posting')
      await frames(page)
      eligibility.resolve()
      await expect(status).toContainText(result)
      await expect(status).not.toContainText('checking free posting')
      expectStable(await finish(), [1])
    } finally { relay.resolve(); eligibility.resolve() }
  })
}
