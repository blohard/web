import { test, expect, card, stranger } from './host.mjs'

async function pictureRecord(page, host) {
  const image = await page.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1])
  const bytes = Buffer.from(image, 'base64')
  const hash = host.record(Buffer.concat([Buffer.from('version/1 image/png\n'), bytes]))
  return { hash, bytes }
}

test('Curated opens pictures and external thumbnails on unlisted parents and replies too', async ({ page, host }) => {
  const { hash, bytes } = await pictureRecord(page, host)
  const text = `![landscape](record:${hash})\nhttps://example.org/article`
  host.policy([stranger])
  const unlisted = '0x' + '44'.repeat(20)
  host.post(1, text, { who: unlisted })
  host.post(2, text, { parent: 1, who: stranger })
  host.post(3, text, { parent: 2, who: unlisted })
  host.post(4, text, { who: stranger })
  await page.route('**/api/status', async route => {
    const status = await (await host.answer(route.request())).json()
    status.gateway.link_previews = true
    await route.fulfill({ json: status })
  })
  const thumbnail = 'https://images.example.org/thumbnail.png'
  await page.route('**/api/link-preview?**', route => route.fulfill({ json: {
    preview: { title: 'A link card', description: 'An article', image: thumbnail },
  } }))
  const referrers = []
  await page.route(thumbnail, route => {
    referrers.push(route.request().headers().referer)
    return route.fulfill({ contentType: 'image/png', body: bytes })
  })

  async function expanded(post) {
    await expect(post.locator('.rec-image-stage img')).toBeVisible()
    await expect(post.locator('.link-preview img')).toBeVisible()
  }
  async function collapsed(post) {
    await expect(post.getByRole('button', { name: 'show picture' })).toBeVisible()
    await expect(post.getByRole('button', { name: 'show image' })).toBeVisible()
    await expect(post.locator('.rec-image-stage img, .link-preview img')).toHaveCount(0)
  }
  await page.goto('/')
  await page.getByRole('button', { name: '[ everyone ]', exact: true }).click()
  const post = card(page, 1)
  await collapsed(post)
  await collapsed(card(page, 4))
  expect(referrers).toEqual([])
  await page.getByRole('button', { name: '[ curated ]', exact: true }).click()
  await expanded(post)
  await expanded(card(page, 2))
  await card(page, 2).getByRole('button', { name: '1 reply', exact: true }).click()
  await expanded(card(page, 3))
  await expect.poll(() => referrers.length).toBeGreaterThan(0)
  expect(new Set(referrers)).toEqual(new Set([undefined]))
  await post.getByRole('link', { name: 'open post #1', exact: true }).click()
  await expect(page).toHaveURL(/\/p\/84532\/1$/)
  await expanded(post)
  await expect(card(page, 2).locator('.link-preview img')).toBeVisible()
  await page.reload()
  await collapsed(post)
})

test('a quote keeps its picture in both threads, with independent hide choices on Back', async ({ page, host }) => {
  const { hash } = await pictureRecord(page, host)
  host.policy([stranger])
  const original = host.post(1, `![whale](record:${hash})`, { who: '0x' + '44'.repeat(20) })
  host.post(2, `post://84532/1?commit=${original.commitment}`, { who: stranger })
  await page.addInitScript(() => localStorage.setItem('blohard.home.tab', JSON.stringify('curated')))
  await page.goto('/')
  const post = card(page, 2)
  const quote = post.locator('.quote')
  const picture = quote.locator('img.zoomable')
  const quotedPost = quote.getByRole('link', { name: 'open quoted post #1' })
  await expect(picture).toBeVisible()
  await post.getByRole('link', { name: 'open post #2' }).click()
  await expect(page).toHaveURL(/\/p\/84532\/2$/)
  await expect(picture).toBeVisible()
  await picture.hover()
  await quote.getByRole('button', { name: 'hide picture' }).click()
  await page.goBack()
  await expect(picture).toBeVisible()
  await page.goForward()
  await expect(quote.getByRole('button', { name: 'show picture' })).toBeVisible()
  await page.goBack()
  await quotedPost.click()
  await expect(page).toHaveURL(/\/p\/84532\/1\?commit=/)
  await expect(card(page, 1).locator('img.zoomable')).toBeVisible()
  await page.goBack()
  await picture.hover()
  await quote.getByRole('button', { name: 'hide picture' }).click()
  await post.getByRole('link', { name: 'open post #2' }).click()
  await expect(quote.getByRole('button', { name: 'show picture' })).toBeVisible()
  await page.goBack()
  await expect(quote.getByRole('button', { name: 'show picture' })).toBeVisible()
})

test('a manual reveal carries only that picture to its thread and survives Back', async ({ page, host }) => {
  const { hash } = await pictureRecord(page, host)
  host.post(1, `![one](record:${hash})`, { who: stranger })
  host.post(2, `![same bytes](record:${hash})`, { parent: 1, who: stranger })
  await page.goto('/')
  await page.getByRole('button', { name: '[ everyone ]', exact: true }).click()
  const post = card(page, 1)
  await post.getByRole('button', { name: 'show picture' }).click()
  await expect(post.locator('img.zoomable')).toBeVisible()
  await post.getByRole('link', { name: 'open post #1' }).click()
  await expect(page).toHaveURL(/\/p\/84532\/1$/)
  await expect(post.locator('img.zoomable')).toBeVisible()
  await expect(card(page, 2).getByRole('button', { name: 'show picture' })).toBeVisible()
  await page.goBack()
  await expect(post.locator('img.zoomable')).toBeVisible()
})

test('opening directly into Curated shows pictures quoted from listed and unlisted authors', async ({ page, host }) => {
  const { hash } = await pictureRecord(page, host)
  host.policy([stranger])
  host.post(1, `![listed](record:${hash})`, { who: stranger })
  host.post(2, `![unlisted](record:${hash})`, { who: '0x' + '44'.repeat(20) })
  host.post(3, 'https://blohard.social/p/84532/1', { who: stranger })
  host.post(4, 'https://blohard.social/p/84532/2', { who: stranger })
  await page.addInitScript(() => localStorage.setItem('blohard.home.tab', JSON.stringify('curated')))
  await page.goto('/')
  for (const id of [3, 4]) await expect(card(page, id).locator('.quote .rec-image-stage img')).toBeVisible()
})

for (const touch of [false, true]) test.describe(touch ? 'touch media controls' : 'mouse media controls', () => {
  test.use({ hasTouch: touch, viewport: { width: touch ? 390 : 1100, height: 900 } })
  test('pictures and preview thumbnails hide from an overlay without opening their destination', async ({ page, host }) => {
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 320; canvas.height = 160
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#527d65'; ctx.fillRect(0, 0, 320, 160)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const bytes = Buffer.from(png, 'base64')
    const hash = host.record(Buffer.concat([Buffer.from('version/1 image/png\n'), bytes]))
    host.post(1, `A picture\n![landscape](record:${hash})`)
    host.post(2, 'https://blohard.social/about')
    await page.route('http://127.0.0.1:8790/about', route => route.fulfill({ contentType: 'text/html', body: '<meta property="og:title" content="A link card"><meta property="og:image" content="https://blohard.social/test-picture.png">' }))
    await page.route('**/test-picture.png', route => route.fulfill({ contentType: 'image/png', body: bytes }))
    await page.goto('/')
    const picture = card(page, 1).locator('.rec-image-box')
    const preview = card(page, 2).locator('.link-preview')
    for (const [container, hideName, showName] of [[picture, 'hide picture', 'show picture'], [preview, 'hide image', 'show image']]) {
      const image = container.locator('img')
      await expect(image).toBeVisible()
      const hide = container.getByRole('button', { name: hideName, exact: true })
      await page.mouse.move(0, 0)
      await expect(hide).toHaveCSS('opacity', touch ? '1' : '0')
      if (!touch) {
        await container.hover()
        await expect(hide).toHaveCSS('opacity', '1')
      }
      const bounds = await container.boundingBox(), button = await hide.boundingBox()
      expect(button.x + button.width).toBeLessThanOrEqual(bounds.x + bounds.width)
      expect(button.y - bounds.y).toBeLessThan(12)
      await page.screenshot({ path: test.info().outputPath(`${hideName}.png`) })
      await hide.click()
      await expect(image).not.toBeVisible()
      const show = container.getByRole('button', { name: showName, exact: true })
      await expect(show).toBeVisible()
      await expect(show).toBeFocused()
      await show.click()
      await expect(image).toBeVisible()
      await expect(container.getByRole('button', { name: hideName, exact: true })).toBeFocused()
      if (!touch) {
        await page.mouse.move(0, 0)
        await expect(hide).toBeFocused()
        await expect(hide).toHaveCSS('opacity', '0')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Shift+Tab')
        await expect(hide).toBeFocused()
        await expect(hide).toHaveCSS('opacity', '1')
        await hide.press('Enter')
        await show.press('Enter')
        await expect(image).toBeVisible()
        await expect(hide).toHaveCSS('opacity', '1')
      }
      await expect(page.locator('.lightbox')).toHaveCount(0)
      await expect(page).toHaveURL('http://127.0.0.1:8790/')
    }
  })
})

test('a full-size picture closes with Escape and when Back leaves its post', async ({ page, host }) => {
  const { hash } = await pictureRecord(page, host)
  host.post(1, `A picture\n![landscape](record:${hash})`)
  await page.goto('/')
  await card(page, 1).getByRole('link', { name: 'open post #1', exact: true }).click()
  await expect(page).toHaveURL(/\/p\/84532\/1$/)

  const picture = card(page, 1).locator('img.zoomable')
  const viewer = page.getByRole('dialog', { name: 'landscape' })
  await picture.click()
  await expect(viewer).toBeVisible()
  await viewer.getByRole('img').click()
  await expect(viewer).toHaveClass(/natural/)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(picture).toBeFocused()

  await picture.press('Enter')
  await expect(viewer).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await expect(viewer).toHaveCount(0)
})
