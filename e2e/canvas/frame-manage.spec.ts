import { test, expect } from '../fixtures/workspace'

type WS = {
  model?: {
    frames?: Array<{ id: string; x: number; y: number; w: number; h: number; label: string; elementIds: string[] }>
  }
  views: {
    systemContextViews: Array<{ key: string; elements: Array<{ id: string; x?: number; y?: number }> }>
  }
}

async function getFrames(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __testGetWorkspace?: () => WS }
    return w.__testGetWorkspace?.()?.model?.frames ?? []
  })
}

test.describe('frame rename, resize, delete, move', () => {
  test('frame title is editable inline via double-click and persists on the frame', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')
    await workspace.page.waitForTimeout(400)
    await workspace.drawFrameAroundNode('Personal Banking Customer')

    const label = workspace.page.getByTestId('frame-label')
    await expect(label).toBeVisible()

    await label.dblclick()
    const input = workspace.page.getByLabel('Rename frame')
    await expect(input).toBeVisible()
    await input.fill('Customer Zone')
    await input.press('Enter')

    await expect(label).toHaveText('Customer Zone')
    const frames = await getFrames(workspace.page)
    expect(frames).toHaveLength(1)
    expect(frames[0].label).toBe('Customer Zone')
  })

  test('frame is resizable after creation and the new geometry persists', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')
    await workspace.page.waitForTimeout(400)
    await workspace.drawFrameAroundNode('Personal Banking Customer')

    const frameNode = workspace.page.locator('.react-flow__node[data-id^="frame-"]')
    await frameNode.locator('.c4-frame-handle').click()

    const handle = frameNode.locator('.react-flow__resize-control.bottom.right')
    await expect(handle).toBeVisible()
    const handleBox = await handle.boundingBox()
    if (!handleBox) throw new Error('resize handle has no bounding box')

    const framesBefore = await getFrames(workspace.page)
    expect(framesBefore).toHaveLength(1)
    const before = framesBefore[0]

    const startX = handleBox.x + handleBox.width / 2
    const startY = handleBox.y + handleBox.height / 2
    await workspace.page.mouse.move(startX, startY)
    await workspace.page.mouse.down()
    await workspace.page.mouse.move(startX + 80, startY + 60, { steps: 10 })
    await workspace.page.mouse.up()
    await workspace.page.waitForTimeout(200)

    const framesAfter = await getFrames(workspace.page)
    expect(framesAfter).toHaveLength(1)
    const after = framesAfter[0]
    expect(after.w).toBeGreaterThan(before.w)
    expect(after.h).toBeGreaterThan(before.h)
    // Origin (x, y) is unaffected by dragging the bottom-right handle.
    expect(after.x).toBeCloseTo(before.x, 0)
    expect(after.y).toBeCloseTo(before.y, 0)
  })

  test('deleting the frame removes only the frame; captured node is unchanged', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')
    await workspace.page.waitForTimeout(400)
    await workspace.drawFrameAroundNode('Personal Banking Customer')

    const wsBefore = await workspace.getWorkspace() as unknown as WS
    const customerBefore = wsBefore.views.systemContextViews
      .flatMap(v => v.elements)
      .find(e => e.id === 'customer')
    expect(customerBefore).toBeTruthy()

    const frameNode = workspace.page.locator('.react-flow__node[data-id^="frame-"]')
    await expect(frameNode).toHaveCount(1)
    await frameNode.getByRole('button', { name: 'Delete frame' }).click()
    await workspace.page.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(frameNode).toHaveCount(0)
    const frames = await getFrames(workspace.page)
    expect(frames).toHaveLength(0)

    // Captured node still on canvas, unmoved.
    await expect(workspace.page.locator('.react-flow__node[data-id="customer"]')).toBeVisible()
    const wsAfter = await workspace.getWorkspace() as unknown as WS
    const customerAfter = wsAfter.views.systemContextViews
      .flatMap(v => v.elements)
      .find(e => e.id === 'customer')
    expect(customerAfter).toEqual(customerBefore)
  })

  test('moving the frame changes only the frame position; captured node does not move or get reparented', async ({ workspace }) => {
    await workspace.loadSample()
    await workspace.setView('SystemContext')
    await workspace.page.waitForTimeout(400)
    await workspace.drawFrameAroundNode('Personal Banking Customer')

    const customerBox = await workspace.page.locator('.react-flow__node[data-id="customer"]').boundingBox()
    if (!customerBox) throw new Error('customer node has no bounding box')

    const framesBefore = await getFrames(workspace.page)
    expect(framesBefore).toHaveLength(1)
    const before = framesBefore[0]

    const handleLocator = workspace.page.locator('.react-flow__node[data-id^="frame-"] .c4-frame-handle')
    const handleBox = await handleLocator.boundingBox()
    if (!handleBox) throw new Error('frame handle has no bounding box')

    const startX = handleBox.x + handleBox.width / 2
    const startY = handleBox.y + handleBox.height / 2
    await workspace.page.mouse.move(startX, startY)
    await workspace.page.mouse.down()
    await workspace.page.mouse.move(startX + 120, startY + 90, { steps: 10 })
    await workspace.page.mouse.up()
    await workspace.page.waitForTimeout(200)

    const framesAfter = await getFrames(workspace.page)
    expect(framesAfter).toHaveLength(1)
    const after = framesAfter[0]
    expect(after.x).not.toBeCloseTo(before.x, 0)
    expect(after.y).not.toBeCloseTo(before.y, 0)
    // Same captured member, not reparented into some other structure.
    expect(after.elementIds).toEqual(before.elementIds)

    // Captured node's own on-screen position is unchanged by the frame drag.
    const customerBoxAfter = await workspace.page.locator('.react-flow__node[data-id="customer"]').boundingBox()
    expect(customerBoxAfter?.x).toBeCloseTo(customerBox.x, 0)
    expect(customerBoxAfter?.y).toBeCloseTo(customerBox.y, 0)
  })
})
