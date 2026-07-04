import { test, expect } from '../fixtures/workspace'

type WS = { model?: { frames?: Array<{ id: string; x: number; y: number; w: number; h: number; label: string; elementIds: string[] }> } }

test.describe('draw-mode frame creation', () => {
  test('toolbar button toggles draw mode with a pressed state', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')

    const drawBtn = workspace.page.getByRole('button', { name: /Draw frame/ })
    await expect(drawBtn).toBeVisible()
    await expect(drawBtn).not.toHaveAttribute('data-active', 'true')

    await drawBtn.click()
    await expect(drawBtn).toHaveAttribute('data-active', 'true')
  })

  test('dragging a rect around a node creates a persisted frame capturing it, then exits draw mode', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')

    const node = await workspace.getNodeByName('Personal Banking Customer')
    const box = await node.boundingBox()
    if (!box) throw new Error('node has no bounding box')

    const drawBtn = workspace.page.getByRole('button', { name: /Draw frame/ })
    await drawBtn.click()
    await expect(drawBtn).toHaveAttribute('data-active', 'true')

    const startX = box.x - 40
    const startY = box.y - 40
    const endX = box.x + box.width + 40
    const endY = box.y + box.height + 40

    await workspace.page.mouse.move(startX, startY)
    await workspace.page.mouse.down()
    await workspace.page.mouse.move(endX, endY, { steps: 10 })
    await workspace.page.mouse.up()
    await workspace.page.waitForTimeout(300)

    // Tool returns to normal select mode after finalize.
    await expect(drawBtn).not.toHaveAttribute('data-active', 'true')

    // A frame node renders on canvas.
    const frameNodes = workspace.page.locator('.react-flow__node[data-id^="frame-"]')
    await expect(frameNodes).toHaveCount(1, { timeout: 3000 })
    await expect(frameNodes.first()).toBeVisible()

    // It's persisted with the captured node's element id.
    const frames = await workspace.page.evaluate(() => {
      const w = window as unknown as { __testGetWorkspace?: () => WS }
      return w.__testGetWorkspace?.()?.model?.frames ?? []
    })
    expect(frames).toHaveLength(1)
    expect(frames[0].elementIds).toContain('customer')
  })

  test('a finalized rect with zero node-centers inside is discarded', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')

    const drawBtn = workspace.page.getByRole('button', { name: /Draw frame/ })
    await drawBtn.click()

    // Drag in an empty corner of the canvas, far from any node.
    await workspace.page.mouse.move(20, 20)
    await workspace.page.mouse.down()
    await workspace.page.mouse.move(90, 90, { steps: 5 })
    await workspace.page.mouse.up()
    await workspace.page.waitForTimeout(300)

    await expect(drawBtn).not.toHaveAttribute('data-active', 'true')

    const frameNodes = workspace.page.locator('.react-flow__node[data-id^="frame-"]')
    await expect(frameNodes).toHaveCount(0)

    const frames = await workspace.page.evaluate(() => {
      const w = window as unknown as { __testGetWorkspace?: () => WS }
      return w.__testGetWorkspace?.()?.model?.frames ?? []
    })
    expect(frames).toHaveLength(0)
  })
})
