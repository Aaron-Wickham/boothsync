// @vitest-environment node
import { expect, it } from "vitest";
import { droppedFolder } from "./droppedFolder";

const drop = (...what: ("folder" | "file")[]) =>
  ({
    files: what.map((w, i) => new File([""], `${w} ${i}`)),
    items: what.map((w) => ({ kind: "file", webkitGetAsEntry: () => ({ isDirectory: w === "folder" }) })),
  }) as unknown as DataTransfer;

it("one folder is taken; two, or a file, say what to drop", () => {
  expect(droppedFolder(drop("folder"))).toMatchObject({ file: { name: "folder 0" } });
  expect(droppedFolder(drop("folder", "folder"))).toEqual({ error: "Drop one folder at a time." });
  expect(droppedFolder(drop("file"))).toEqual({ error: "That's a file. Drop the folder it's in." });
  expect(droppedFolder(drop("file", "file"))).toEqual({ error: "Those are files. Drop the folder they're in." });
  expect(droppedFolder(drop())).toBeNull();
});
