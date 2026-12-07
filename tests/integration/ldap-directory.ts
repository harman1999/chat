import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Attribute, Change, Client } from "ldapts";
import { randomBytes } from "node:crypto";

/** A real directory (OpenLDAP, from docker-compose.test.yml) for the tests to put people in and take out. */
export const BASE = "dc=helix,dc=test";
export const PEOPLE = `ou=people,${BASE}`;
export const GROUPS = `ou=groups,${BASE}`;
export const ADMIN_DN = `cn=admin,${BASE}`;
export const ADMIN_PASSWORD = "adminpw-test-1";
export const DIRECTORY_URL = "ldap://127.0.0.1:1389";

export interface Person {
  uid: string;
  dn: string;
  mail: string;
  password: string;
}

const added: string[] = [];

export async function directoryAdmin(): Promise<Client> {
  const client = new Client({ url: DIRECTORY_URL, connectTimeout: 5_000 });
  await client.bind(ADMIN_DN, ADMIN_PASSWORD);
  return client;
}

/** Whether a directory is there to test against (the runner starts one; a bare `vitest run` will not have one). */
export async function directoryAvailable(): Promise<boolean> {
  try {
    const client = await directoryAdmin();
    await client.unbind();
    return true;
  } catch {
    return false;
  }
}

export async function ensurePeopleUnit(): Promise<void> {
  const client = await directoryAdmin();
  try {
    await client.add(PEOPLE, { objectClass: ["organizationalUnit"], ou: "people" });
  } catch {
    /* already there */
  } finally {
    await client.unbind();
  }
}

export async function addPerson(options: { mail: string; name?: string; password?: string; title?: string; department?: string; uid?: string; extra?: Record<string, string> }): Promise<Person> {
  const uid = options.uid ?? `u${randomBytes(4).toString("hex")}`;
  const password = options.password ?? `dir-pass-${randomBytes(5).toString("hex")}`;
  const dn = `uid=${uid},${PEOPLE}`;
  const client = await directoryAdmin();
  try {
    await client.add(dn, {
      objectClass: ["inetOrgPerson"],
      uid,
      cn: options.name ?? `Person ${uid}`,
      sn: "Person",
      mail: options.mail,
      userPassword: password,
      ...(options.title ? { title: options.title } : {}),
      ...(options.department ? { departmentNumber: options.department } : {}),
      ...(options.extra ?? {}),
    });
  } finally {
    await client.unbind();
  }
  added.push(dn);
  return { uid, dn, mail: options.mail, password };
}

export async function ensureGroupsUnit(): Promise<void> {
  const client = await directoryAdmin();
  try {
    await client.add(GROUPS, { objectClass: ["organizationalUnit"], ou: "groups" });
  } catch {
    /* already there */
  } finally {
    await client.unbind();
  }
}

/** A group of people (`member`, or `uniqueMember` for a groupOfUniqueNames). Removed with the people at the end. */
export async function addGroup(name: string, memberDns: string[], unique = false): Promise<string> {
  const dn = `cn=${name},${GROUPS}`;
  const client = await directoryAdmin();
  try {
    await client.add(dn, unique ? { objectClass: ["groupOfUniqueNames"], cn: name, uniqueMember: memberDns } : { objectClass: ["groupOfNames"], cn: name, member: memberDns });
  } finally {
    await client.unbind();
  }
  added.push(dn);
  return dn;
}

export async function setGroupMembers(dn: string, memberDns: string[]): Promise<void> {
  const client = await directoryAdmin();
  try {
    await client.modify(dn, new Change({ operation: "replace", modification: new Attribute({ type: "member", values: memberDns }) }));
  } finally {
    await client.unbind();
  }
}

export async function changePassword(person: Person, password: string): Promise<void> {
  const client = await directoryAdmin();
  try {
    await client.modify(person.dn, new Change({ operation: "replace", modification: new Attribute({ type: "userPassword", values: [password] }) }));
  } finally {
    await client.unbind();
  }
  person.password = password;
}

export async function removePerson(dn: string): Promise<void> {
  const client = await directoryAdmin();
  try {
    await client.del(dn);
  } catch {
    /* already gone */
  } finally {
    await client.unbind();
  }
}

export async function removeAddedPeople(): Promise<void> {
  const client = await directoryAdmin();
  try {
    for (const dn of added.splice(0)) await client.del(dn).catch(() => undefined);
  } finally {
    await client.unbind();
  }
}

/** The certificate authority the test directory's certificate was made by, read from the container. */
export function directoryCa(): string {
  return execFileSync("docker", ["exec", "helix-test-openldap-1", "cat", "/container/service/slapd/assets/certs/ca.crt"]).toString();
}

/** A different authority (made on the spot), for "this certificate was not signed by the one you trust". */
export function unrelatedCa(): string {
  const dir = mkdtempSync(join(tmpdir(), "helix-ca-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(dir, "k.pem"), "-subj", "/CN=Unrelated CA", "-days", "1", "-out", join(dir, "c.pem")], { stdio: "ignore" });
    return readFileSync(join(dir, "c.pem"), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
