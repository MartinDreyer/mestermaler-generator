// Guards the image pipeline in ../../src: the same image, settings and seed must keep
// giving exactly the same puzzle. If you change the pipeline on purpose, look at the new
// output and update the hash.
import { strict as assert } from "assert";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { test } from "node:test";
import { generatePuzzle } from "../src/generate";
import { Settings } from "../../src/settings";

test("the pipeline is deterministic and unchanged", async () => {
    // npm test runs with backend/ as cwd.
    const image = readFileSync(path.join(process.cwd(), "test/fixtures/engine-input.png"));
    const result = await generatePuzzle(image, Object.assign(new Settings(), { randomSeed: 42 }));
    assert.equal(`${result.width}x${result.height}`, "1764x1587");
    assert.equal(result.palette.length, 4);
    assert.equal(createHash("sha256").update(result.svg).digest("hex"), "01a8578fd7dc326746c0f3cb4bea41e7270f5ea7e96f6047aa53abb1bcc71aa5");
});
