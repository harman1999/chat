import { describe, expect, it } from "vitest";
import { conditionsHold, eventText, matches, render, type WorkflowEvent } from "../../server/lib/workflows";

const message = (text: string, channelId = "c1", userId = "u1"): WorkflowEvent => ({ kind: "message", workspaceId: "w", channelId, channelName: "ops", text, userName: "Ada", userId });
const moved = (columnId = "col1", channelId = "c1"): WorkflowEvent => ({ kind: "card_moved", workspaceId: "w", channelId, channelName: "ops", columnId, columnName: "Done", cardTitle: "Ship it", userName: "Ada", userId: "u1" });
const joined = (channelId = "c1", userId = "u2"): WorkflowEvent => ({ kind: "member_joined", workspaceId: "w", channelId, channelName: "ops", userName: "Bo", userId });
const reacted = (emoji = "👍", text = "Release notes", channelId = "c1", userId = "u3"): WorkflowEvent => ({ kind: "reaction", workspaceId: "w", channelId, channelName: "ops", emoji, text, userName: "Cy", userId });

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

describe("the trigger for someone joining", () => {
  it("fires for a join in its own channel, and for nothing else", () => {
    const trigger = { type: "member_joined", channelId: "c1" } as const;
    expect(matches(trigger, joined())).toBe(true);
    expect(matches(trigger, joined("c2"))).toBe(false);
    expect(matches(trigger, message("joined"))).toBe(false);
    expect(matches({ type: "message_keyword", channelId: "c1", keyword: "x" }, joined())).toBe(false);
  });
});

describe("the trigger for a reaction", () => {
  it("fires for any reaction in its channel, or only for the emoji it names", () => {
    const any = { type: "reaction_added", channelId: "c1" } as const;
    const thumbs = { type: "reaction_added", channelId: "c1", emoji: "👍" } as const;
    const custom = { type: "reaction_added", channelId: "c1", emoji: ":party:" } as const;
    expect(matches(any, reacted("🎉"))).toBe(true);
    expect(matches(thumbs, reacted("👍"))).toBe(true);
    expect(matches(thumbs, reacted("🎉"))).toBe(false);
    expect(matches(custom, reacted(":party:"))).toBe(true);
    expect(matches(custom, reacted("party"))).toBe(false); // the emoji exactly as reacted
    expect(matches(any, reacted("👍", "x", "c2"))).toBe(false);
    expect(matches(any, message("👍"))).toBe(false);
  });
});

describe("conditions", () => {
  it("hold when there are none", () => {
    expect(conditionsHold([], message("anything"))).toBe(true);
  });

  it("look at the text (any case): of a message, of the message reacted to, of a card's title — and a join has none", () => {
    expect(eventText(message("Hello"))).toBe("Hello");
    expect(eventText(reacted("👍", "Release notes"))).toBe("Release notes");
    expect(eventText(moved())).toBe("Ship it");
    expect(eventText(joined())).toBe("");
    expect(conditionsHold([{ type: "text_contains", value: "URGENT" }], message("this is urgent"))).toBe(true);
    expect(conditionsHold([{ type: "text_contains", value: "urgent" }], message("calm"))).toBe(false);
    expect(conditionsHold([{ type: "text_excludes", value: "test" }], message("a TEST run"))).toBe(false);
    expect(conditionsHold([{ type: "text_excludes", value: "test" }], message("real run"))).toBe(true);
    expect(conditionsHold([{ type: "text_contains", value: "notes" }], reacted())).toBe(true);
    expect(conditionsHold([{ type: "text_contains", value: "ship" }], moved())).toBe(true);
  });

  it("look at who did it: wrote, reacted, moved or joined", () => {
    expect(conditionsHold([{ type: "person_is", userId: "u1" }], message("x", "c1", "u1"))).toBe(true);
    expect(conditionsHold([{ type: "person_is", userId: "u1" }], message("x", "c1", "u9"))).toBe(false);
    expect(conditionsHold([{ type: "person_is_not", userId: "u1" }], message("x", "c1", "u1"))).toBe(false);
    expect(conditionsHold([{ type: "person_is_not", userId: "u1" }], joined("c1", "u2"))).toBe(true);
    expect(conditionsHold([{ type: "person_is", userId: "u3" }], reacted())).toBe(true);
  });

  it("all have to hold", () => {
    const both = [{ type: "text_contains", value: "ship" }, { type: "person_is", userId: "u1" }] as const;
    expect(conditionsHold([...both], message("ship it", "c1", "u1"))).toBe(true);
    expect(conditionsHold([...both], message("ship it", "c1", "u2"))).toBe(false);
    expect(conditionsHold([...both], message("hold it", "c1", "u1"))).toBe(false);
  });
});

describe("templates for the new events", () => {
  it("fill {{emoji}} and, for a reaction, {{text}} with the message reacted to — and a join has neither", () => {
    expect(render("{{user}} reacted {{emoji}} to “{{text}}” in #{{channel}}", reacted("🎉", "Release  notes"))).toBe("Cy reacted 🎉 to “Release notes” in #ops");
    expect(render("welcome {{user}} to #{{channel}}{{text}}{{emoji}}", joined())).toBe("welcome Bo to #ops");
    expect(render("{{emoji}}", message("x"))).toBe("");
  });

  it("never fills in what was filled in, so a person's name or text cannot add placeholders", () => {
    expect(render("{{text}}", reacted("👍", "{{user}} {{emoji}}"))).toBe("{{user}} {{emoji}}");
  });
});
