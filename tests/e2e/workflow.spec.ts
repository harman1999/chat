import { expect, test } from "@playwright/test";
import { cleanUp, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

test.describe("workflows (administration)", () => {
  test("an administrator makes a workflow, turns it off, reads its history, and removes it", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Answer");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("e2e-keyword");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("Hello {{user}}");
    await page.getByRole("button", { name: "Save workflow" }).click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list.getByText(name)).toBeVisible();
    await expect(list).toContainText("e2e-keyword");
    const toggle = page.getByRole("switch", { name: `${name} on` });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();

    await list.getByRole("button", { name: "History" }).click();
    await expect(page.getByRole("list", { name: `${name} history` })).toContainText("It has not run yet");
    await list.getByRole("button", { name: "Remove" }).click();
    await expect(list.getByText(name)).toHaveCount(0);
    watch.expectNone();
  });

  test("an administrator changes a saved workflow: Edit fills the form, Update workflow keeps it as one workflow", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Change");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("first-word");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("Hello {{user}}");
    await page.getByRole("button", { name: "Save workflow" }).click();
    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list).toContainText("first-word");

    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Word or phrase")).toHaveValue("first-word"); // the form now holds it
    await expect(page.getByLabel("Step 1 message")).toHaveValue("Hello {{user}}");
    await page.getByLabel("Word or phrase").fill("second-word");
    await page.getByLabel("Step 1 message").fill("Changed for {{user}}");
    await page.getByRole("button", { name: "Update workflow" }).click();

    await expect(page.getByText("Workflow saved")).toBeVisible();
    await expect(list).toContainText("second-word");
    await expect(list).not.toContainText("first-word");
    await expect(list.getByText(name)).toHaveCount(1); // changed in place, not copied
    await expect(page.getByRole("button", { name: "Save workflow" })).toBeVisible(); // the form is back to making a new one
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("the Save button stays off until the form is complete", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    const save = page.getByRole("button", { name: "Save workflow" });
    await expect(save).toBeDisabled();
    await page.locator("#wf-name").fill("x");
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("word");
    await expect(save).toBeDisabled(); // no step yet
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("hi");
    await expect(save).toBeEnabled();
  });
});

test.describe("workflow triggers and conditions", () => {
  test("a reaction trigger with an emoji and an only-if condition is saved, described, and loaded back for editing", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Cheer");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("When", { exact: true }).selectOption("reaction_added");
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Emoji").fill("🎉");
    await page.getByRole("button", { name: "Only if…" }).click();
    await page.getByLabel("Condition 1 text").fill("release");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("{{user}} cheered {{emoji}} for {{text}}");
    await page.getByRole("button", { name: "Save workflow" }).click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list.getByText(name)).toBeVisible();
    await expect(list).toContainText("someone reacts with 🎉");
    await expect(list).toContainText("only if the text has “release”");

    // loaded back into the form for changing, with the emoji and the condition
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Emoji")).toHaveValue("🎉");
    await expect(page.getByLabel("Condition 1 text")).toHaveValue("release");
    await page.getByRole("button", { name: "Remove condition 1" }).click();
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await expect(list).not.toContainText("only if the text has");
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("a join trigger offers only conditions about who, and drops text conditions it cannot use", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    await page.getByRole("button", { name: "Only if…" }).click(); // for a keyword trigger: a text condition
    await expect(page.getByLabel("Condition 1 text")).toBeVisible();
    await page.getByLabel("When", { exact: true }).selectOption("member_joined");
    await expect(page.getByLabel("Condition 1 text")).toHaveCount(0); // dropped: a join has no text
    await page.getByRole("button", { name: "Only if…" }).click();
    const options = await page.getByLabel("Condition 1", { exact: true }).locator("option").allTextContents();
    expect(options).toEqual(["It was done by", "It was not done by"]);
  });
});

test.describe("schedule, webhook and otherwise", () => {
  test("a webhook workflow shows its address once, a new address replaces it, and otherwise steps need an only-if", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Hook");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("When", { exact: true }).selectOption("webhook");
    await expect(page.getByLabel("In channel")).toHaveCount(0); // a webhook listens to no channel
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("Hook: {{text}}");
    // otherwise steps only once there is an only-if to fail
    await expect(page.getByRole("group", { name: "Otherwise" })).toHaveCount(0);
    await page.getByRole("button", { name: "Only if…" }).click();
    await page.getByLabel("Condition 1", { exact: true }).selectOption("text_excludes");
    await page.getByLabel("Condition 1 text").fill("ignore");
    await expect(page.getByLabel("Condition 1", { exact: true }).locator("option")).toHaveText(["The text contains", "The text does not contain"]); // no people for a webhook
    await page.getByRole("button", { name: "Add an otherwise step" }).click();
    await page.getByLabel("Otherwise, step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Otherwise, step 1 message").fill("Ignored");
    await page.getByRole("button", { name: "Save workflow" }).click();

    const box = page.getByRole("status", { name: "Webhook address" });
    await expect(box).toContainText("/api/v1/hooks/workflow/hlx_wfh_");
    await expect(box).toContainText("not shown again");
    const first = (await box.locator("code").textContent())!;
    await box.getByRole("button", { name: "Done" }).click();
    await expect(box).toHaveCount(0);

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list).toContainText("its web address is called");
    expect(await page.content()).not.toContain(first); // the address is not kept anywhere on the page afterwards

    await list.getByRole("button", { name: "New address" }).last().click();
    const second = (await box.locator("code").textContent())!;
    expect(second).not.toBe(first);
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("a schedule asks how often, what time and which zone; weekly asks for a day; it has no only-if", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Standup");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("When", { exact: true }).selectOption("schedule");
    await expect(page.getByRole("button", { name: "Only if…" })).toHaveCount(0);
    await page.getByLabel("How often").selectOption("week");
    await page.getByLabel("On which day").selectOption("1");
    await page.getByLabel("At what time (HH:MM)").fill("09:30");
    await page.getByLabel("Time zone").fill("Europe/London");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("Standup {{date}}");
    const save = page.getByRole("button", { name: "Save workflow" });
    await page.getByLabel("At what time (HH:MM)").fill("9am");
    await expect(save).toBeDisabled(); // not a time
    await page.getByLabel("At what time (HH:MM)").fill("09:30");
    await expect(save).toBeEnabled();
    await save.click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list).toContainText("every Monday at 09:30 (Europe/London)");
    // loaded back for editing
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("How often")).toHaveValue("week");
    await expect(page.getByLabel("At what time (HH:MM)")).toHaveValue("09:30");
    await expect(page.getByLabel("Time zone")).toHaveValue("Europe/London");
    await page.getByRole("button", { name: "Cancel" }).click();
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("a step can send to a web address outside: it is hidden once saved, and editing keeps it", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Outside");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("e2e-outside");
    await page.getByLabel("Step 1 does").selectOption("call_url");
    await expect(page.getByLabel("Step 1 channel")).toHaveCount(0); // a web call has no channel
    const save = page.getByRole("button", { name: "Save workflow" });
    await page.getByLabel("Step 1 message").fill("{{user}}: {{text}}");
    await expect(save).toBeDisabled(); // no address yet
    await page.getByLabel("Step 1 web address").fill("http://127.0.0.1:9/hook-secret-xyz");
    await save.click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list.getByText(name)).toBeVisible();
    await expect(list).toContainText("send to 127.0.0.1:9");
    expect(await page.content()).not.toContain("hook-secret-xyz");

    // the signing secret is shown once, at saving
    const box = page.getByRole("status", { name: "Signing secret" });
    await expect(box).toContainText("hlx_wfs_");
    await expect(box).toContainText("not shown again");
    const first = (await box.locator("code").first().textContent())!;
    await box.getByRole("button", { name: "Done" }).click();
    expect(await page.content()).not.toContain(first);
    await list.getByRole("button", { name: "New signing secret" }).last().click();
    expect(await box.locator("code").first().textContent()).not.toBe(first);
    await box.getByRole("button", { name: "Done" }).click();

    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Step 1 web address")).toHaveValue("http://127.0.0.1:9/(hidden)");
    await page.getByLabel("Step 1 message").fill("changed {{text}}");
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await expect(list).toContainText("send to 127.0.0.1:9");
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("a schedule can run every few minutes, with no time to type", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    const name = unique("Often");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("When", { exact: true }).selectOption("schedule");
    await page.getByLabel("How often").selectOption("minutes-10");
    await expect(page.getByLabel("At what time (HH:MM)")).toHaveCount(0);
    await expect(page.getByLabel("How often").locator("option").first()).toHaveText("Every 5 minutes"); // never more often
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("tick");
    await page.getByRole("button", { name: "Save workflow" }).click();
    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list).toContainText("every 10 minutes (");
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("How often")).toHaveValue("minutes-10");
    await page.getByRole("button", { name: "Cancel" }).click();
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("otherwise-if branches are added in order, saved, described, loaded back, and need their own condition and step", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Triage");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("ticket");
    // branches only once there is an only-if to fail
    await expect(page.getByRole("button", { name: /Add an “otherwise if”/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Only if…" }).click();
    await page.getByLabel("Condition 1 text").fill("urgent");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("URGENT {{text}}");

    const save = page.getByRole("button", { name: "Save workflow" });
    await page.getByRole("button", { name: /Add an “otherwise if”/ }).click();
    await expect(save).toBeDisabled(); // the branch has neither a word nor a step yet
    await page.getByLabel("Otherwise if 1, condition 1 text").fill("billing");
    await page.getByLabel("Otherwise if 1, step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Otherwise if 1, step 1 message").fill("BILLING {{text}}");
    await expect(save).toBeEnabled();
    await page.getByRole("button", { name: /Add an “otherwise if”/ }).click();
    await page.getByLabel("Otherwise if 2, condition 1 text").fill("bug");
    await page.getByLabel("Otherwise if 2, step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Otherwise if 2, step 1 message").fill("BUG {{text}}");
    await save.click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list).toContainText("(then 2 “otherwise if”s)");
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Otherwise if 1, condition 1 text")).toHaveValue("billing");
    await expect(page.getByLabel("Otherwise if 2, step 1 message")).toHaveValue("BUG {{text}}");
    await page.getByRole("button", { name: "Remove otherwise if 1", exact: true }).click(); // the second becomes the first
    await expect(page.getByLabel("Otherwise if 1, condition 1 text")).toHaveValue("bug");
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await expect(list).toContainText("(then 1 “otherwise if”)");
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("an outside step takes login headers, hides their values once saved, and asks for them again", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    await page.locator("#wf-name").fill(unique("Logged in"));
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("login");
    await page.getByLabel("Step 1 does").selectOption("call_url");
    await page.getByLabel("Step 1 web address").fill("http://127.0.0.1:9/path/secret");
    await page.getByLabel("Step 1 message").fill("hello {{text}}");
    const save = page.getByRole("button", { name: "Save workflow" });
    await expect(page.getByText("Later steps can use what the service answers")).toBeVisible();
    await page.getByRole("button", { name: "Add a login header" }).click();
    await expect(save).toBeDisabled(); // a header needs a name and a value
    await page.getByLabel("Step 1 header 1 name").fill("Authorization");
    await page.getByLabel("Step 1 header 1 value").fill("Bearer e2e-secret-value");
    await expect(page.getByLabel("Step 1 header 1 value")).toHaveAttribute("type", "password");
    await expect(save).toBeEnabled();
    await save.click();
    await page.getByRole("status", { name: "Signing secret" }).getByRole("button", { name: "Done" }).click();
    const list = page.getByRole("list", { name: "Workflows" });
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Step 1 header 1 name")).toHaveValue("Authorization");
    await expect(page.getByLabel("Step 1 header 1 value")).toHaveValue("(hidden)"); // the secret is not given back
    await expect(page.locator("body")).not.toContainText("e2e-secret-value");
    await page.getByRole("button", { name: "Remove step 1 header 1" }).click();
    await expect(page.getByLabel("Step 1 header 1 name")).toHaveCount(0);
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("an outside step can log in first: its credentials are hidden once saved and asked for again", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    await page.locator("#wf-name").fill(unique("Token"));
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("tokenping");
    await page.getByLabel("Step 1 does").selectOption("call_url");
    await page.getByLabel("Step 1 web address").fill("http://127.0.0.1:9/api");
    await page.getByLabel("Step 1 message").fill("hello {{text}}");
    const save = page.getByRole("button", { name: "Save workflow" });
    await expect(save).toBeEnabled();
    await page.getByRole("button", { name: "Log in to another service first" }).click();
    await expect(save).toBeDisabled(); // the login needs an address and its fields
    await page.getByLabel("Step 1 login address").fill("http://127.0.0.1:9/oauth/token");
    await page.getByLabel("Step 1 login field 1 name").fill("client_id");
    await page.getByLabel("Step 1 login field 1 value").fill("e2e-client");
    await page.getByRole("button", { name: "Add a login field" }).click();
    await page.getByLabel("Step 1 login field 2 name").fill("client_secret");
    await page.getByLabel("Step 1 login field 2 value").fill("e2e-login-secret");
    await expect(page.getByLabel("Step 1 login field 2 value")).toHaveAttribute("type", "password");
    await expect(page.getByLabel("Step 1 token field")).toHaveValue("access_token");
    await expect(page.getByLabel("Step 1 token header")).toHaveValue("Authorization");
    await expect(page.getByLabel("Step 1 token prefix")).toHaveValue("Bearer ");
    await expect(save).toBeEnabled();
    await save.click();
    await page.getByRole("status", { name: "Signing secret" }).getByRole("button", { name: "Done" }).click();
    const list = page.getByRole("list", { name: "Workflows" });
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Step 1 login address")).toHaveValue("http://127.0.0.1:9/(hidden)");
    await expect(page.getByLabel("Step 1 login field 2 name")).toHaveValue("client_secret");
    await expect(page.getByLabel("Step 1 login field 2 value")).toHaveValue("(hidden)"); // not given back
    await expect(page.locator("body")).not.toContainText("e2e-login-secret");
    await page.getByRole("button", { name: "Remove step 1 login", exact: true }).click(); // take the login away
    await expect(page.getByLabel("Step 1 login address")).toHaveCount(0);
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });
  test("a Basic login sets up its two fields, and they are hidden once saved", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    await page.locator("#wf-name").fill(unique("Basic"));
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("basicping");
    await page.getByLabel("Step 1 does").selectOption("call_url");
    await page.getByLabel("Step 1 web address").fill("http://127.0.0.1:9/api");
    await page.getByLabel("Step 1 message").fill("hello {{text}}");
    await page.getByRole("button", { name: "Log in to another service first" }).click();
    await page.getByLabel("Step 1 login address").fill("http://127.0.0.1:9/login");
    await page.getByLabel("Step 1 login format").selectOption("basic");
    // the two fields appear with their fixed names
    await expect(page.getByLabel("Step 1 login field 1 name")).toHaveValue("username");
    await expect(page.getByLabel("Step 1 login field 2 name")).toHaveValue("password");
    await page.getByLabel("Step 1 login field 1 value").fill("e2e-svc-user");
    await page.getByLabel("Step 1 login field 2 value").fill("e2e-basic-secret");
    await page.getByRole("button", { name: "Save workflow" }).click();
    await page.getByRole("status", { name: "Signing secret" }).getByRole("button", { name: "Done" }).click();
    const list = page.getByRole("list", { name: "Workflows" });
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Step 1 login format")).toHaveValue("basic");
    await expect(page.getByLabel("Step 1 login field 1 value")).toHaveValue("(hidden)");
    await expect(page.getByLabel("Step 1 login field 2 value")).toHaveValue("(hidden)");
    await expect(page.locator("body")).not.toContainText("e2e-basic-secret");
    await expect(page.locator("body")).not.toContainText("e2e-svc-user");
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });
});
