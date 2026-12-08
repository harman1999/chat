import { describe, expect, it } from "vitest";
import { matches, render, type WorkflowEvent } from "../../server/lib/workflows";

const message = (text: string, channelId = "c1"): WorkflowEvent => ({ kind: "message", workspaceId: "w", channelId, channelName: "ops", text, userName: "Ada" });
const moved = (columnId = "col1", channelId = "c1"): WorkflowEvent => ({ kind: "card_moved", workspaceId: "w", channelId, channelName: "ops", columnId, columnName: "Done", cardTitle: "Ship it", userName: "Ada" });

describe("matches", () => {
  it("finds a keyword anywhere in a message, ignoring case, in its own channel only", () => {
    const trigger = { type: "message_keyword", channelId: "c1", keyword: "Deploy" } as const;
    expect(matches(trigger, message("we should DEPLOY now"))).toBe(true);
    expect(matches(trigger, message("nothing here"))).toBe(false);
    expect(matches(trigger, message("deploy", "c2"))).toBe(false);
    expect(matches(trigger, moved())).toBe(false);
  });
  it("matches a card moved to its column, in its channel", () => {
    const trigger = { type: "card_moved", channelId: "c1", columnId: "col1" } as const;
    expect(matches(trigger, moved())).toBe(true);
    expect(matches(trigger, moved("col2"))).toBe(false);
    expect(matches(trigger, moved("col1", "c2"))).toBe(false);
    expect(matches(trigger, message("col1"))).toBe(false);
  });
});

describe("render", () => {
  it("fills the placeholders", () => {
    expect(render("{{user}} moved {{card}} to {{column}} in #{{channel}}", moved())).toBe("Ada moved Ship it to Done in #ops");
    expect(render("{{ user }} said: {{text}}", message("  hello \n  there "))).toBe("Ada said: hello there");
  });
  it("leaves unknown placeholders alone, empties ones that do not apply, and never fills in what it inserted", () => {
    expect(render("{{nope}} [{{card}}]", message("x"))).toBe("{{nope}} []");
    expect(render("said: {{text}}", message("{{user}} {{channel}}"))).toBe("said: {{user}} {{channel}}");
  });
  it("shortens a very long message", () => {
    expect(render("{{text}}", message("a".repeat(1000))).length).toBe(300);
  });
});
