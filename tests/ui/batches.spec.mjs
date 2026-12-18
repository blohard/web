import { test, expect, card } from './host.mjs'

test('Everyone batches key badges and bodies on both first load and paging', async ({ page, host }) => {
  const market = host.chain.contract
  const posts = Array.from({ length: 40 }, (_, i) => host.post(i + 1, `text number ${i + 1}`, {
    who: '0x' + (100 + i).toString(16).padStart(40, '0'),
  }))
  const byAuthor = new Map(posts.map(post => [post.author, post.id]))
  const calls = []
  await page.addInitScript(() => localStorage.setItem('blohard.home.tab', JSON.stringify('everyone')))
  await page.route('**/api/status', async route => {
    const status = await (await host.answer(route.request())).json()
    status.keyrings = [{ chain: host.chain.id, market, start_block: 0 }]
    await route.fulfill({ json: status })
  })
  await page.route('**/keyring/activity?*', route => route.fulfill({ json: { market, checkpoint: host.at.checkpoint, items: [], next: null } }))
  await page.route('**/keyring/*/balances?*', route => route.fulfill({ status: 503, json: { error: 'syncing' } }))
  await page.route('**/api/names/*', route => {
    const address = new URL(route.request().url()).pathname.split('/').pop()
    return route.fulfill({ json: { name: `person${byAuthor.get(address)}.eth`, source: 'ens', avatar: null } })
  })
  await page.route('**/key-activations', route => route.fulfill({ json: { market, checkpoint: host.at.checkpoint,
    active: route.request().postDataJSON().accounts.map(address => Number(byAuthor.get(address)) % 2 === 0) } }))
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/^\/api\/(content|bodies)\b|\/(keyring\/.*balances|key-activations)$/.test(path)) calls.push(path)
  })
  await page.goto('/')
  for (const total of [20, 40]) {
    if (total === 40) await page.getByRole('button', { name: /show more posts/ }).click()
    await expect(page.locator('article.msg .author').filter({ hasText: /\.eth$/ })).toHaveCount(total)
    await expect(page.locator('article.msg .key-badge')).toHaveCount(total / 2)
    for (const post of posts.slice(40 - total, 60 - total)) {
      const row = card(page, Number(post.id))
      await expect(row).toContainText(`text number ${post.id}`)
      await expect(row).toContainText(`person${post.id}.eth`)
      await expect(row.locator('.key-badge')).toHaveCount(Number(post.id) % 2 === 0 ? 1 : 0)
    }
    expect(calls.sort()).toEqual(['/api/bodies', '/api/chains/84532/key-activations'])
    calls.length = 0
  }
})

test('missing posts share one automatic retry with no requests per card', async ({ page, host }) => {
  for (let i = 1; i <= 15; i++) host.post(i, `Delayed body ${i}`)
  const sizes = []
  await page.route('**/api/bodies', async route => {
    const { hashes } = route.request().postDataJSON()
    sizes.push(hashes.length)
    if (sizes.length === 1) return route.fulfill({ json: hashes.map(() => ({ code: 'content_not_found' })) })
    await route.fallback()
  })
  await page.goto('/')
  await expect(card(page, 1)).toContainText('Delayed body 1', { timeout: 10000 })
  await expect(card(page, 15)).toContainText('Delayed body 15')
  expect(sizes).toEqual([15, 15])
})

test('different quoted posts share one further snapshot and body request', async ({ page, host }) => {
  const stranger = '0x' + '33'.repeat(20)
  const originals = Array.from({ length: 8 }, (_, i) => host.post(i + 1, `Original ${i + 1}`, { who: stranger }))
  for (const post of originals) {
    host.post(10 + Number(post.id), `For account://${stranger}\npost://84532/${post.id}?commit=${post.commitment}`)
  }
  const calls = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/^\/api\/(content|bodies)\b|\/state$|\/message\//.test(path)) calls.push(path)
  })
  await page.goto('/')
  await expect(page.locator('article.msg .quote')).toHaveCount(originals.length)
  for (const post of originals) {
    await expect(card(page, 10 + Number(post.id)).locator('.quote')).toContainText(`Original ${post.id}`)
  }
  expect(calls).toEqual(['/api/bodies', '/api/chains/84532/state', '/api/bodies'])
})
