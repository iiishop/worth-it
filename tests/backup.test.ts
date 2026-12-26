import "fake-indexeddb/auto";
import { test, expect } from "vitest";
import { Library } from "../src/data/library";
import { describeFile } from "../src/services/backup";

test("Preview uses the validated original, never the file modification time", async () => {
  const db = new Library("preview");
  await db.initialize();
  const raw = await db.exportBackup();
  const { exportedAt, ...v1 } = JSON.parse(raw);
  const filename = "WorthIt-20220102T030405Z.json";
  const preview = describeFile(filename, raw);
  expect(preview.json).toBe(raw);
  expect(preview.time).toBe(new Date(exportedAt).toLocaleString());
  expect(preview.categoryCount).toBe(7);
  const legacy = JSON.stringify({ ...v1, version: 1 });
  expect(describeFile(filename, legacy).time).toContain("来自文件名");
  for (const name of ["renamed.json", "WorthIt-20220230T030405Z.json"])
    expect(describeFile(name, legacy).time).toBe("导出时间未提供");
  expect(() => describeFile(filename, '{"version":2}')).toThrow();
  await db.delete();
});
