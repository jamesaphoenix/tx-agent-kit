import { user } from "@domains/auth/schema";
import { createUserFactory } from "@domains/auth/testing";
import { connect } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { workerContext } from "@tx-agent-kit/testing";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { member, organization } from "./schema";
import { createMemberFactory, createOrganizationFactory } from "./testing";

const database = connect(env.CONTROL_DB);

/** Creates an organization with one member per role. A member's id is its position in the list. */
const organizationWith = async (...roles: ReadonlyArray<string>) => {
  const { id } = createOrganizationFactory(workerContext);
  await database.insert(organization).values(createOrganizationFactory(workerContext, { id }));
  for (const [index, role] of roles.entries()) {
    const person = createUserFactory(workerContext, {
      email: `${crypto.randomUUID()}@example.test`,
    });
    await database.insert(user).values(person);
    await database.insert(member).values(
      createMemberFactory(workerContext, {
        id: `${id}:${String(index)}`,
        organizationId: id,
        userId: person.id,
        role,
      }),
    );
  }
  const position = (index: number) => eq(member.id, `${id}:${String(index)}`);
  return {
    dissolve: () => database.delete(organization).where(eq(organization.id, id)),
    remove: (index: number) => database.delete(member).where(position(index)),
    setRole: (index: number, role: string) =>
      database.update(member).set({ role }).where(position(index)),
    roles: async () =>
      (
        await database
          .select({ role: member.role })
          .from(member)
          .where(eq(member.organizationId, id))
          .orderBy(member.id)
      ).map((row) => row.role),
  };
};

const because = (message: string) => ({
  cause: { message: expect.stringContaining(message) },
});

it.each(["owner", "owner,admin", "admin, owner"])(
  "keeps the only owner when their role is stored as '%s'",
  async (role) => {
    const team = await organizationWith(role, "admin");
    const reason = because("Transfer ownership before");

    await expect(team.remove(0)).rejects.toMatchObject(reason);
    await expect(team.setRole(0, "admin")).rejects.toMatchObject(reason);
    expect(await team.roles()).toEqual([role, "admin"]);
  },
);

it("lets an owner step down once another member owns the organization", async () => {
  const team = await organizationWith("owner", "admin", "owner,admin");

  await team.setRole(0, "admin");
  await team.remove(0);
  expect(await team.roles()).toEqual(["admin", "owner,admin"]);
});

it("keeps the last administrator of an organization that has no owner", async () => {
  const team = await organizationWith("admin", "member");
  const reason = because("The last administrator cannot be");

  await expect(team.remove(0)).rejects.toMatchObject(reason);
  await expect(team.setRole(0, "member")).rejects.toMatchObject(reason);
  await team.setRole(0, "owner");
  expect(await team.roles()).toEqual(["owner", "member"]);
});

it("removes every member when the organization itself is deleted", async () => {
  const team = await organizationWith("owner", "admin", "member");

  await team.dissolve();
  expect(await team.roles()).toEqual([]);
});
