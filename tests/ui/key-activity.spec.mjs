import { test, expect, author, stranger, card, deferred, routeNames } from './host.mjs'

const tx = `0x${'44'.repeat(32)}`
const purchase = block => ({ position: { block: String(block), log: 1 }, timestamp: 1_800_000_000 + block, transaction: tx,
  event: { kind: 'trade', creator: author, holder: stranger, buy: true, amount: 2, supply: 2 } })
async function configure(page, host, read) {
  const market = host.chain.contract
  await page.route('**/api/status', async route => {
    const status = await (await host.answer(route.request())).json()
    status.keyrings = [{ chain: host.chain.id, market, start_block: 0 }]
    await route.fulfill({ json: status })
  })
  await page.route('**/keyring/*/balances?*', route => route.fulfill({ json: { market, view: 'holding', active: false, own_balance: 0, total: 0, entries: [], next: null, checkpoint: host.at.checkpoint } }))
  await page.route('**/keyring/activity?*', async route => {
    const answer = read(new URL(route.request().url()))
    if (!answer) return route.fulfill({ status: 503, json: { code: 'keyring_syncing', error: 'syncing' } })
    await route.fulfill({ json: { market, checkpoint: { block: '1000', hash: tx }, ...answer } })
  })
  await page.addInitScript(() => localStorage.setItem('blohard.home.tab', JSON.stringify('everyone')))
}
const activity = page => page.locator('[data-feed-row^="key/"]')

test('a purchase avatar keeps its space and opens the buyer profile', async ({ page, host }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const item = purchase(30)
  item.event.holder = author
  item.event.creator = stranger
  await configure(page, host, () => ({ items: [item], next: null }))

  const release = deferred()
  await page.route('https://avatars.invalid/alice.png', async route => {
    await release.promise
    await route.fallback()
  })
  const row = activity(page)
  const geometry = () => row.evaluate(node => {
    const { width, height } = node.querySelector('.avatar').getBoundingClientRect()
    return { width, height, textLeft: node.querySelector('.activity-link').getBoundingClientRect().left }
  })
  let before
  await page.goto('/')
  try {
    await expect(row).toContainText("alice.eth just bought 2 of bob.eth's keys!")
    await expect(row.locator('svg.avatar')).toBeVisible()
    before = await geometry()
  } finally { release.resolve() }

  const picture = row.locator('img.avatar')
  await expect(picture).toBeVisible()
  await picture.evaluate(img => img.decode())
  expect(await geometry()).toEqual(before)
  expect(before).toMatchObject({ width: 32, height: 32 })
  await picture.click()
  await expect(page).toHaveURL(`/u/84532/${author}`)
})

test('a purchase keeps its height when long names arrive on a phone', async ({ page, host }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  host.post(1, 'Below the purchase')
  await configure(page, host, () => ({ items: [purchase(30)], next: null }))
  const release = deferred()
  const name = 'a-long-account-name.base.eth'
  await routeNames(page, async () => {
    await release.promise
    return { name, source: 'basenames', avatar: null }
  })
  try {
    await page.goto('/')
    const row = activity(page), post = card(page, 1)
    await expect(row).toBeVisible()
    await expect(post).toBeVisible()
    const before = await post.boundingBox()
    release.resolve()
    await expect(row.locator('.name')).toHaveText([name, name])
    expect((await post.boundingBox()).y).toBeCloseTo(before.y, 0)
  } finally { release.resolve() }
})

test('Everyone interleaves purchases and transfers, card backgrounds open the market and other streams stay posts only', async ({ page, host }) => {
  host.policy([author])
  host.post(20, 'ordinary post')
  const transfer = { ...purchase(40), event: { kind: 'transfer', creator: author, from: stranger, to: author, amount: 1 } }
  let reads = 0
  await configure(page, host, () => { reads++; return { items: [transfer, purchase(30)], next: null } })
  await page.goto('/')
  await expect(activity(page)).toHaveCount(2)
  await expect(activity(page).nth(1)).toContainText("bob.eth just bought 2 of alice.eth's keys!")
  await expect(activity(page).first()).toContainText("bob.eth just transferred 1 of alice.eth's keys to alice.eth!")
  await expect(activity(page).first().getByRole('link', { name: /view profile/ })).toHaveAttribute('href', `/u/84532/${stranger}`)
  await expect(card(page, 20)).toBeVisible()
  expect(await page.locator('[data-feed-row]').evaluateAll(nodes => nodes.map(n => n.dataset.feedRow).filter(x => x.startsWith('key/') || x === '20'))).toEqual(['key/40/1', 'key/30/1', '20'])
  // The card's padding hits the same link as its text, without a wallet action.
  await page.evaluate(() => document.addEventListener('click', e => {
    const link = e.target.closest('a')
    if (link?.pathname.endsWith('/keys')) { window.cardDestination = link.pathname; e.preventDefault(); e.stopImmediatePropagation() }
  }, { capture: true }))
  await activity(page).nth(1).locator('.key-activity').click({ position: { x: 5, y: 5 } })
  expect(await page.evaluate(() => window.cardDestination)).toBe(`/u/84532/${author}/keys`)
  await page.getByRole('button', { name: '[ curated ]', exact: true }).click()
  await expect(card(page, 20)).toBeVisible()
  await expect(activity(page)).toHaveCount(0)
  await page.getByRole('button', { name: '[ following ]', exact: true }).click()
  await expect(card(page, 20)).toBeVisible()
  await expect(activity(page)).toHaveCount(0)
  expect(reads).toBe(1)
})

test('key-only pages paginate and quiet activity appears only after Refresh', async ({ page, host }) => {
  let latest = 45
  await configure(page, host, url => {
    const before = Number(url.searchParams.get('before_block') ?? latest + 1)
    const top = Math.min(before - 1, latest)
    const count = Math.min(top, 100)
    return { items: Array.from({ length: count }, (_, i) => purchase(top - i)), next: top > count ? { block: String(top - count + 1), log: 1 } : null }
  })
  await page.clock.install()
  await page.goto('/')
  await expect(activity(page)).toHaveCount(20)
  latest = 46
  await page.clock.runFor(30_000)
  const refresh = page.getByRole('button', { name: /refresh/ })
  await expect(refresh).toBeVisible()
  await page.getByRole('button', { name: /show more posts/ }).click()
  await expect(activity(page)).toHaveCount(40)
  await expect(refresh).toBeVisible()
  await page.getByRole('button', { name: /show more posts/ }).click()
  await expect(activity(page)).toHaveCount(45)
  await expect(page.getByText("you've reached the end of this stream")).toBeVisible()
  await expect(refresh).toBeVisible()
  await expect(activity(page)).toHaveCount(45)
  await refresh.click()
  await expect(activity(page)).toHaveCount(46)
  await expect(activity(page).first()).toHaveAttribute('data-feed-row', 'key/46/1')
  await expect(refresh).toHaveCount(0)
})

test('an unavailable key index leaves posts readable and its retry recovers', async ({ page, host }) => {
  host.post(20, 'still readable')
  let available = false
  await configure(page, host, () => available ? { items: [purchase(30)], next: null } : null)
  await page.goto('/')
  await expect(card(page, 20)).toBeVisible()
  await expect(page.getByText('could not update key activity.')).toBeVisible()
  available = true
  await page.getByRole('button', { name: '[ try again ]', exact: true }).click()
  await expect(activity(page)).toHaveCount(1)
  await expect(page.getByText('could not update key activity.')).toHaveCount(0)
})


test('activation cards show initial purchases once, including activation without keys', async ({ page, host }) => {
  const activation = (block, creator, amount) => ({ ...purchase(block), event: { kind: 'activated', creator, amount } })
  await configure(page, host, () => ({ items: [purchase(40), activation(30, author, 3), activation(20, stranger, 0)], next: null }))
  await page.goto('/')
  await expect(activity(page)).toHaveCount(3)
  await expect(activity(page).nth(1)).toContainText('alice.eth just activated account keys and bought 3 of their own keys!')
  await expect(activity(page).nth(2)).toContainText('bob.eth just activated account keys!')
  await expect(activity(page).nth(2)).not.toContainText('bought')
  await expect(activity(page).nth(1).getByRole('link', { name: /just activated/ })).toHaveAttribute('href', `/u/84532/${author}/keys`)
  await expect(activity(page).first()).toContainText("bob.eth just bought 2 of alice.eth's keys!")
})


for (const width of [390, 1100]) for (const updates of ['posts', 'keys', 'both']) {
  test(`refresh acknowledges ${updates} updates while key activity is loading at ${width}px`, async ({ page, host }) => {
    await page.setViewportSize({ width, height: 900 })
    let items = [purchase(10)]
    await configure(page, host, () => ({ items, next: null }))
    await page.clock.install()
    host.post(20, 'Old post')
    await page.goto('/')
    await expect(card(page, 20)).toBeVisible()
    await expect(activity(page)).toHaveCount(1)
    if (updates !== 'keys') host.post(30, 'New post')
    if (updates !== 'posts') items = [purchase(40), purchase(10)]
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const refresh = page.locator('.refresh-control')
    await expect(refresh).toBeVisible()
    if (updates !== 'keys') await expect(refresh).toContainText('1 new')
    if (updates !== 'posts') await expect(refresh).toHaveAttribute('title', 'new activity is waiting. press to show it')
    const started = deferred(), release = deferred()
    let reads = 0
    await page.route('**/keyring/activity?*', async route => {
      reads++
      started.resolve()
      await release.promise
      await route.fallback()
    })
    try {
      await refresh.click()
      await started.promise
      await expect(refresh).toHaveAttribute('aria-busy', 'true')
      await expect(refresh).toHaveAttribute('aria-disabled', 'true')
      await expect(refresh).toContainText('refreshing')
      await page.clock.runFor(350)
      await expect(refresh.locator('.spinner')).toBeVisible()
      // A second event cannot enqueue another refresh, even without native disabling.
      await refresh.dispatchEvent('click')
      await page.clock.runFor(350)
      expect(reads).toBe(1)
      await expect(card(page, 20)).toBeVisible()
      await expect(card(page, 30)).toHaveCount(0)
    } finally { release.resolve() }
    if (updates !== 'keys') await expect(card(page, 30)).toBeVisible()
    await expect(activity(page)).toHaveCount(updates === 'posts' ? 1 : 2)
    await page.clock.runFor(200)
    await expect(refresh).toHaveCount(0)
    expect(reads).toBe(1)
  })
}

test('a failed key refresh releases the button and lets the reader retry', async ({ page, host }) => {
  let items = [purchase(10)], available = true
  await configure(page, host, () => available ? { items, next: null } : null)
  host.post(20, 'Old post')
  await page.goto('/')
  await expect(card(page, 20)).toBeVisible()
  items = [purchase(40), purchase(10)]
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const refresh = page.locator('.refresh-control')
  await expect(refresh).toBeVisible()
  available = false
  await refresh.click()
  await expect(page.getByText('could not update key activity.')).toBeVisible()
  await expect(refresh).toHaveAttribute('aria-busy', 'false')
  await expect(refresh).toHaveAttribute('aria-disabled', 'false')
  await expect(activity(page)).toHaveCount(1)
  available = true
  await refresh.click()
  await expect(activity(page)).toHaveCount(2)
  await expect(page.getByText('could not update key activity.')).toHaveCount(0)
  await expect(refresh).toHaveCount(0)
})

test('leaving a pending refresh does not keep the next stream busy', async ({ page, host }) => {
  let items = [purchase(10)]
  await configure(page, host, () => ({ items, next: null }))
  host.post(20, 'Old post')
  await page.goto('/')
  await expect(card(page, 20)).toBeVisible()
  items = [purchase(40), purchase(10)]
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const refresh = page.locator('.refresh-control')
  await expect(refresh).toBeVisible()
  const started = deferred(), release = deferred()
  await page.route('**/keyring/activity?*', async route => {
    started.resolve()
    await release.promise
    await route.fallback()
  }, { times: 1 })
  try {
    await refresh.click()
    await started.promise
    await expect(refresh).toHaveAttribute('aria-busy', 'true')
    await page.getByRole('button', { name: '[ following ]', exact: true }).click()
    await expect(card(page, 20)).toBeVisible()
    await expect(refresh).toHaveCount(0)
  } finally { release.resolve() }
  host.post(30, 'New followed post')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(refresh).toContainText('1 new')
  await expect(refresh).toHaveAttribute('aria-busy', 'false')
  await refresh.click()
  await expect(card(page, 30)).toBeVisible()
})
