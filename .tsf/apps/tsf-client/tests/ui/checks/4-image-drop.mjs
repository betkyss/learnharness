// An image dragged over the message box shows the drop zone, waits above the box as a thumbnail, and goes with the
// next message into the transcript.
export const name = "image drop";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export async function run(t) {
  const fails = [];
  const p = await t.open({ width: 1440, height: 900 });
  const composer = p.locator(".composer");
  const data = await p.evaluateHandle((b64) => {
    const d = new DataTransfer();
    d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "dot.png", { type: "image/png" }));
    return d;
  }, PNG);
  await composer.dispatchEvent("dragenter", { dataTransfer: data });
  await composer.dispatchEvent("dragover", { dataTransfer: data });
  await p.waitForTimeout(200);
  if (!(await p.locator(".drop-zone").isVisible())) fails.push("no drop zone while dragging");
  await composer.dispatchEvent("drop", { dataTransfer: data });
  await p.waitForSelector(".attached-image img", { timeout: 10_000 });
  if (await p.locator(".drop-zone").count()) fails.push("the drop zone stays after the drop");
  await p.locator("textarea[aria-label='Message the agent']").fill("What is in this picture?");
  await p.getByRole("button", { name: "Send", exact: true }).click();
  await p.waitForSelector(".msg-images img", { timeout: 15_000 });
  if (await p.locator(".attached-image").count()) fails.push("the thumbnail stays above the box after sending");
  return fails;
}
