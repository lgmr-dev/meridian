import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

export default function isolateTmpdir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "meridian-vitest-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = root;
  return () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    const leftovers = fs.readdirSync(root);
    fs.rmSync(root, { recursive: true, force: true });
    if (leftovers.length) {
      process.exitCode = 1;
      console.error(
        `Tests left ${leftovers.length} entries in the temporary directory, for example ${leftovers.slice(0, 5).join(", ")}. Remove each temporary file or folder in the test that creates it. To find that test, run each test file alone.`
      );
    }
  };
}
