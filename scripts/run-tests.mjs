import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();

function testFiles(directory) {
  return readdirSync(join(root, directory), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
    .map((entry) => join(directory, entry.name));
}

const groups = [
  testFiles("scripts").sort(),
  testFiles("packages/mcp/test").sort(),
];

if (!groups.some((files) => files.length)) {
  console.error("未找到测试文件");
  process.exit(1);
}

for (const files of groups) {
  if (!files.length) continue;
  const result = spawnSync(process.execPath, ["--test", "--test-timeout=120000", ...files], {
    cwd: root,
    stdio: "inherit",
    timeout: 180000,
    killSignal: "SIGTERM",
  });
  if (result.error) {
    console.error(`测试组执行失败: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
