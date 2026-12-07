import { describe, expect, it } from "vitest";
import { parseInline } from "@/lib/message-format";

const emoji = (text: string) => parseInline(text).filter((token) => token.type === "emoji").map((token) => (token as { name: string }).name);

describe("custom emoji in a message", () => {
  it("finds :name: where it stands alone, or beside punctuation", () => {
    expect(emoji("great :party_parrot: work")).toEqual(["party_parrot"]);
    expect(emoji(":ship_it:")).toEqual(["ship_it"]);
    expect(emoji("(:ship_it:) and :LGTM:!")).toEqual(["ship_it", "lgtm"]);
    expect(emoji(":one: :two:")).toEqual(["one", "two"]);
  });

  it("does not take times, paths, or a name that is too short or too long", () => {
    expect(emoji("at 10:30:45 sharp")).toEqual([]);
    expect(emoji("ratio 3:12:15")).toEqual([]);
    expect(emoji("see key:value:more")).toEqual([]);
    expect(emoji(":a:")).toEqual([]);
    expect(emoji(`:${"x".repeat(33)}:`)).toEqual([]);
    expect(emoji("::")).toEqual([]);
    expect(emoji(":has space:")).toEqual([]);
  });

  it("leaves code, links and mentions alone", () => {
    expect(emoji("`:in_code:`")).toEqual([]);
    expect(emoji("https://example.com/a:b_c:d")).toEqual([]);
    expect(parseInline("hello @sam :wave_x:").map((token) => token.type)).toEqual(["text", "mention", "text", "emoji"]);
  });
});
