import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { cleanUp, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

/** Shared channels (administration): offer, answer, end; and the badge on a shared channel. */
test.describe("shared channels", () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const made: string[] = [];
  const workspace = async (name: string) => {
    const slug = unique("partner");
    const id = `ws_${slug}`;
    await pool.query(`INSERT INTO workspaces (id, name, slug, initials) VALUES ($1,$2,$3,'PW')`, [id, name, slug]);
    made.push(id);
    return { id, slug };
  };
  test.afterAll(async () => {
    if (made.length) await pool.query(`DELETE FROM workspaces WHERE id = ANY($1)`, [made]);
    await pool.end();
  });

  test("an administrator offers a channel, it opens when accepted, shows a badge, and can be ended", async ({ browser }) => {
    const admin = await makePerson("admin");
    const partner = await workspace(unique("Partner Co"));
    const wsId = (await pool.query(`SELECT workspace_id FROM users WHERE id = $1`, [admin.id])).rows[0].workspace_id as string;
    const channelId = `ch_${unique("own")}`;
    const channelName = unique("ours");
    await pool.query(`INSERT INTO channels (id, workspace_id, kind, name, member_count) VALUES ($1,$2,'public',$3,0)`, [channelId, wsId, channelName]);
    await pool.query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2)`, [channelId, admin.id]);
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    await page.getByLabel("Channel", { exact: true }).selectOption({ label: `#${channelName}` });
    await expect(page.getByRole("button", { name: "Offer channel" })).toBeDisabled();
    await page.getByLabel("Workspace address").fill(partner.slug);
    await page.getByRole("button", { name: "Offer channel" }).click();

    const list = page.getByRole("list", { name: "Shared channels" });
    await expect(list).toContainText("Waiting for them");
    await expect(list).toContainText("Partner Co");

    // the other side accepts (their screen is the same one, seen from their workspace)
    await pool.query(`UPDATE channel_shares SET status = 'active' WHERE partner_workspace_id = $1`, [partner.id]);
    await page.goto("/workspace");
    await page.getByRole("button", { name: new RegExp(channelName) }).first().click();
    await expect(page.getByTestId("shared-badge")).toContainText("Shared · Partner Co");

    await page.goto("/admin/system");
    await expect(list).toContainText("Open");
    await list.getByRole("button", { name: "End share" }).click();
    await expect(list.getByText("Partner Co")).toHaveCount(0);
    watch.expectNone();
  });

  test("an offer made to this workspace is accepted from the same screen", async ({ browser }) => {
    const admin = await makePerson("admin");
    const hostName = unique("Host Co");
    const host = await workspace(hostName);
    const mine = (await pool.query(`SELECT workspace_id FROM users WHERE id = $1`, [admin.id])).rows[0].workspace_id as string;
    const channelId = `ch_${unique("shared")}`;
    await pool.query(`INSERT INTO channels (id, workspace_id, kind, name, member_count) VALUES ($1,$2,'public',$3,0)`, [channelId, host.id, unique("theirs")]);
    await pool.query(`INSERT INTO channel_shares (id, channel_id, host_workspace_id, partner_workspace_id) VALUES ($1,$2,$3,$4)`, [`shr_${unique("x")}`, channelId, host.id, mine]);

    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    const list = page.getByRole("list", { name: "Shared channels" });
    await expect(list).toContainText(`${hostName} offers you`);
    await expect(list).toContainText("Waiting for you");
    await list.getByRole("button", { name: "Accept" }).click();
    await expect(list).toContainText("Open");
    expect((await pool.query(`SELECT status FROM channel_shares WHERE channel_id = $1`, [channelId])).rows[0].status).toBe("active");
    watch.expectNone();
  });
});
