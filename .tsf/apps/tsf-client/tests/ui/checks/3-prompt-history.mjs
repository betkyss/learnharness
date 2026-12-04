// Up and Down in the message box walk sent and cleared prompts, newest first, and give the draft back. The history
// survives a reload.
export const name = "prompt history";

export async function run(t) {
  const fails = [];
  const p = await t.open({ width: 1280, height: 800 });
  const box = p.locator("textarea[aria-label='Message the agent']");
  const send = async (text) => {
    await box.pressSequentially(text);
    await box.press("Enter");
    await p.waitForTimeout(1200);
  };
  await box.click();
  await send("first prompt");
  await send("second prompt");
  await box.pressSequentially("a draft I cleared");
  await box.press("ControlOrMeta+a");
  await box.press("Backspace");
  await box.pressSequentially("half typ");
  for (let i = 0; i < 8; i++) await box.press("Backspace");
  await box.pressSequentially("current draft");
  const walk = async (key) => {
    const seen = [];
    for (let i = 0; i < 5; i++) {
      await box.press(key);
      seen.push(await box.inputValue());
    }
    return seen.join(" > ");
  };
  const up = await walk("ArrowUp");
  const wantUp = "half typ > a draft I cleared > second prompt > first prompt > first prompt";
  if (up !== wantUp) fails.push(`Up walked: ${up}`);
  const down = await walk("ArrowDown");
  const wantDown = "second prompt > a draft I cleared > half typ > current draft > current draft";
  if (down !== wantDown) fails.push(`Down walked: ${down}`);
  await p.reload({ waitUntil: "load" });
  await box.waitFor();
  await box.click();
  await box.press("ArrowUp");
  if ((await box.inputValue()) !== "half typ") fails.push(`after a reload Up gave "${await box.inputValue()}"`);

  // A prompt that wraps: Up below its first line as shown moves the caret, and only Up on the first line walks back.
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
  const caretTo = (at) => box.evaluate((el, at) => el.setSelectionRange(at, at), at);
  const caret = () => box.evaluate((el) => el.selectionStart);
  await box.press("ArrowDown");
  await box.fill(long);
  await caretTo(long.length);
  await box.press("ArrowUp");
  if ((await box.inputValue()) !== long) fails.push(`Up on a wrapped prompt's last line left it for "${await box.inputValue()}"`);
  else if ((await caret()) >= long.length) fails.push("Up on a wrapped prompt's last line did not move the caret");
  await caretTo(3);
  await box.press("ArrowDown");
  if ((await box.inputValue()) !== long) fails.push(`Down on a wrapped prompt's first line left it for "${await box.inputValue()}"`);
  await caretTo(3);
  await box.press("ArrowUp");
  if ((await box.inputValue()) !== "half typ") fails.push(`Up on a wrapped prompt's first line gave "${await box.inputValue()}"`);

  // Editing a recalled prompt keeps the draft it replaced: the next Up finds it.
  await box.press("End");
  await box.pressSequentially(" edited");
  await box.press("ArrowUp");
  if ((await box.inputValue()) !== long) fails.push(`after editing a recalled prompt Up gave "${(await box.inputValue()).slice(0, 40)}", not the draft`);
  await caretTo(long.length);
  await box.press("ArrowDown");
  if ((await box.inputValue()) !== "half typ edited") fails.push(`Down back from the draft gave "${(await box.inputValue()).slice(0, 40)}"`);
  return fails;
}
