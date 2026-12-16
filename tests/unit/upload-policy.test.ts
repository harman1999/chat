import { describe, expect, it } from "vitest";
import { hasExecutableName, looksExecutable } from "@server/lib/upload-policy";

describe("programs and scripts, by name", () => {
  it.each(["setup.exe", "INSTALL.MSI", "run.bat", "go.cmd", "deploy.sh", "tool.jar", "app.apk", "x.ps1", "macro.vbs", "disk.dmg", "a.b.c.exe", "script.SH"])("%s is a program or script", (name) => {
    expect(hasExecutableName(name)).toBe(true);
  });
  it.each(["invoice.hta.", "invoice.hta. .", "setup.exe ", "run.bat...", "a.exe:Zone.Identifier", "payload.ps1:stream"])("%s is a program once Windows has dropped the trailing dots and spaces or the stream", (name) => {
    expect(hasExecutableName(name)).toBe(true);
  });
  it.each(["notes.txt", "report.pdf", "photo.png", "data.json", "app.js", "style.css", "archive.zip", "exe", "sh", "readme", "executive.docx", "bash.md", "program.exe.txt"])("%s is not", (name) => {
    expect(hasExecutableName(name)).toBe(false);
  });
});

describe("programs and scripts, by their first bytes", () => {
  it("recognises Windows, Linux, macOS binaries and shebang scripts", () => {
    expect(looksExecutable(Buffer.from("MZ\x90\x00\x03\x00\x00\x00", "latin1"))).toBe(true);
    expect(looksExecutable(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]))).toBe(true);
    expect(looksExecutable(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]))).toBe(true);
    expect(looksExecutable(Buffer.from([0xfe, 0xed, 0xfa, 0xce, 0, 0, 0, 7]))).toBe(true);
    expect(looksExecutable(Buffer.from("#!/bin/sh\necho hi\n"))).toBe(true);
  });
  it("leaves documents, images, text and short files alone", () => {
    expect(looksExecutable(Buffer.from("Hello, MZ is in the middle"))).toBe(false);
    expect(looksExecutable(Buffer.from("%PDF-1.7\n"))).toBe(false);
    expect(looksExecutable(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(false);
    expect(looksExecutable(Buffer.from("PK\x03\x04", "latin1"))).toBe(false); // zip / docx
    expect(looksExecutable(Buffer.from("MZ"))).toBe(false); // too short to say
    expect(looksExecutable(Buffer.alloc(0))).toBe(false);
  });
});
