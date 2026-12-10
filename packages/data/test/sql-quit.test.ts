import { describe, expect, test } from "bun:test";
import { SessionManager, sqlSessions } from "@kedalion/sql";
import { dataModule } from "../src";
import { createFakeDriver } from "../../sql/test/fake-connection";

describe("data module and the ui SQL session", () => {
  test("quit guard lists a pending transaction, onQuit rolls back and closes", async () => {
    const driver = createFakeDriver();
    sqlSessions.set(new SessionManager({ creds: async () => ({ connectString: "db", user: "u", password: "p", readOnlyAccount: false }), connect: driver.connect }));
    const sessions = sqlSessions.get();
    expect(await dataModule.quitGuard!()).toBeUndefined();
    await sessions.ui.run("c1", "update t set a = 1");
    expect(await dataModule.quitGuard!()).toBe("An uncommitted SQL transaction will be rolled back.");
    await sessions.ui.commit("c1");
    expect(await dataModule.quitGuard!()).toBeUndefined();
    await sessions.ui.run("c1", "delete from t");
    await dataModule.onQuit!();
    expect(driver.conns[0]!.log.slice(-2)).toEqual(["ROLLBACK", "CLOSE"]);
    expect(await dataModule.quitGuard!()).toBeUndefined();
  });

  test("the data module serves the sql routes", () => {
    const ids = dataModule.routes.map((r) => r.def.id);
    for (const id of ["data.sql.run", "data.sql.cancel", "data.sql.commit", "data.sql.rollback", "data.sql.disconnect", "data.sql.status", "data.sql.explain", "data.sql.schema", "data.connections.test"]) {
      expect(ids).toContain(id);
    }
  });
});
