// @vitest-environment node

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import config from "../../eslint.config.js";

async function lintSource(source) {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: config,
  });
  const [{ messages }] = await eslint.lintText(source, { filePath: "src/App.jsx" });
  return messages;
}

describe("Meridian JSX ESLint usage rule", () => {
  it("treats rendered JSX components as used variables", async () => {
    const messages = await lintSource(`
      import Used from "./Used.jsx";
      import motion from "./motion.js";

      export default function App() {
        return (
          <main>
            <Used />
            <motion.section />
          </main>
        );
      }
    `);

    expect(messages.filter((message) => message.ruleId === "no-unused-vars")).toEqual([]);
  });

  it("still reports imports that are not rendered", async () => {
    const messages = await lintSource(`
      import Used from "./Used.jsx";
      import Unused from "./Unused.jsx";

      export default function App() {
        return <Used />;
      }
    `);

    expect(
      messages
        .filter((message) => message.ruleId === "no-unused-vars")
        .map((message) => message.message)
    ).toEqual(["'Unused' is defined but never used."]);
  });
});
