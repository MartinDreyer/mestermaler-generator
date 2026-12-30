import { strict as assert } from "node:assert";
import { test } from "node:test";
import { refuse } from "../src/guard.ts";

const ADMIN = "admin@example.com";
const loggedInAs = (email?: string) => ({ getIdentity: async () => ({ email }) });
const get = new Request("https://panel.example/");
const post = (origin?: string) => new Request("https://panel.example/api/daily/run", { method: "POST", headers: origin ? { origin } : {} });

test("closed until ADMIN_EMAIL is set, even with a login", async () => {
    assert.equal((await refuse(get, loggedInAs(ADMIN), undefined))?.status, 503);
    assert.equal((await refuse(get, loggedInAs(""), " "))?.status, 503);
});

test("closed without Cloudflare Access", async () => {
    assert.equal((await refuse(get, undefined, ADMIN))?.status, 403);
});

test("closed to every other account, and when the identity can't be read", async () => {
    assert.equal((await refuse(get, loggedInAs("someone@example.com"), ADMIN))?.status, 403);
    assert.equal((await refuse(get, loggedInAs(undefined), ADMIN))?.status, 403);
    assert.equal((await refuse(get, { getIdentity: async () => { throw new Error("down"); } }, ADMIN))?.status, 403);
});

test("open to the admin, whatever the case of the address", async () => {
    assert.equal(await refuse(get, loggedInAs("Admin@Example.com"), ADMIN), null);
    assert.equal(await refuse(post("https://panel.example"), loggedInAs(ADMIN), ADMIN), null);
});

test("other websites can't make changes with the admin's login", async () => {
    assert.equal((await refuse(post("https://evil.example"), loggedInAs(ADMIN), ADMIN))?.status, 403);
});
