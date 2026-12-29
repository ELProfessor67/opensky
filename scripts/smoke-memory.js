// The real app remembers something, shows it and forgets it again. The AI is
// made up, and nothing leaves the computer.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

module.exports = async function checkMemory({
  bar,
  run,
  check,
  open,
  row,
  answering,
  saved,
}) {
  const picture = async (name) => {
    if (!process.env.SKY_TEST_IMAGES) return;
    await wait(500);
    fs.writeFileSync(
      path.join(process.env.SKY_TEST_IMAGES, name + ".png"),
      (await bar.webContents.capturePage()).toPNG(),
    );
  };
  const notes = () => (saved().memory?.notes ?? []).map(({ text }) => text);
  const ask = async (text, answer, note) => {
    Object.assign(answering, { text: answer, note });
    await run(`sky.send("command", ${JSON.stringify(text)})`);
    await check(
      `mode === "idle" && $("sheet").innerText.includes(${JSON.stringify(answer)})`,
    );
  };
  const button = (label) =>
    `[...$("settings").querySelectorAll("button")].find((b) => [b.textContent, b.getAttribute("aria-label")].includes(${JSON.stringify(label)}))`;
  try {
    await run('sky.invoke("memory", "clear")');
    const fact = "Work email is in the Chrome profile Office";
    await ask("My work email is in Office", "Good to know.", {
      note: fact,
      replaces: 0,
    });
    // The answer says what was saved, so nothing is kept in secret.
    await check(
      `$("sheet").innerText.includes(${JSON.stringify("Remembered: " + fact)})`,
    );
    assert.match(answering.noted, /^Saved/);
    assert.deepEqual(notes(), [fact]);
    await picture("memory-saved");

    // The next request already knows it, and so does the next conversation.
    await ask("Which profile do I use?", "Office.");
    assert(answering.told.includes(fact));
    await run('sky.send("stop")');
    await run('sky.invoke("set", "slow", true)');
    await run('sky.invoke("set", "preferences", "Be brief.")');
    await ask("And now?", "Still Office.");
    assert(answering.told.includes(fact));
    assert(answering.told.includes('asked "Which profile do I use?"'));

    await ask("My password is hunter22", "I won’t keep that.", {
      note: "Password is hunter22",
      replaces: 0,
    });
    assert.match(answering.noted, /^Not saved/);
    assert(!JSON.stringify(saved().memory).includes("hunter22"));

    await open("more");
    await check(`${row("Memory")}.innerText.includes("1 note")`);
    await run(row("Memory") + ".click()");
    await check(`panel.innerText.includes(${JSON.stringify(fact)})`);
    await run('noteField().value = "My name is Sam"');
    await run(button("Add") + ".click()");
    await check('panel.innerText.includes("My name is Sam")');
    assert.equal(await run("noteField().value"), "");
    await run('noteField().value = "pin 4821"');
    await run(button("Add") + ".click()");
    await check(
      'panel.innerText.includes("That looks like a password or a long number.")',
    );
    await run('noteField().value = ""');
    await picture("memory");
    await run(button("Forget: " + fact) + ".click()");
    await check(`!panel.innerText.includes(${JSON.stringify(fact)})`);
    assert.deepEqual(notes(), ["My name is Sam"]);

    // Off means that it's neither sent nor added to.
    await run(row("Remember things") + ".click()");
    await check('panel.innerText.includes("Nothing new is saved")');
    await picture("memory-off");
    const before = JSON.stringify(saved().memory);
    await run("closeSettings()");
    await ask("Who am I?", "I don’t know.", { note: "x", replaces: 0 });
    assert(!answering.told.includes("Sam"));
    assert.equal(answering.noted, undefined);
    assert.equal(JSON.stringify(saved().memory), before);

    await open("memory");
    await run(row("Remember things") + ".click()");
    await check("!!noteField()");
    await run(button("Forget everything") + ".click()");
    await check('panel.innerText.includes("Forget everything?")');
    await picture("memory-forget");
    await run(button("Cancel") + ".click()");
    await check('panel.innerText.includes("My name is Sam")');
    await run(button("Forget everything") + ".click()");
    await run(button("Forget everything") + ".click()");
    await check('!panel.innerText.includes("My name is Sam")');
    assert.deepEqual([notes(), saved().memory.recent], [[], []]);
  } finally {
    Object.assign(answering, { text: "", note: undefined });
    await run('sky.send("stop"); closeSettings(); closeSheet(); refresh()');
    await run('sky.invoke("set", "slow", false)');
    await run('sky.invoke("set", "preferences", "")');
    await run('sky.invoke("set", "remember", true)');
    await run('sky.invoke("memory", "clear")');
  }
  console.log("Remembering and forgetting passed");
};
