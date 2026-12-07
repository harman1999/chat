import { problem } from "./http";
import type { PlaybookResult } from "../repo/playbooks";

/** The answer for a failed playbook change. */
export function playbookProblem(result: Extract<PlaybookResult, { ok: false }>): Response {
  switch (result.reason) {
    case "not_found": return problem(404, "not_found", "Not found");
    case "forbidden": return problem(403, "forbidden", "Only the person who made a playbook, or an administrator, can change it.");
    case "limit": return problem(409, "limit", "There is no room for that.");
    case "name_taken": return problem(409, "name_taken", "A playbook with that name already exists.");
    case "bad_column": return problem(400, "bad_column", "That column is not on this board.");
  }
}
