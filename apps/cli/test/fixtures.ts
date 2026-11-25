import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const validSpec = {
  name: "Team Task Tracker",
  summary: "Small teams track tasks on a shared board.",
  roles: [
    { name: "admin", description: "Manages the team" },
    { name: "member", description: "Works on tasks" },
  ],
  entities: [{ name: "Task", description: "A unit of work", fields: [{ name: "title", type: "string" }] }],
  pages: [{ name: "Board", route: "/board", description: "Task board", roles: ["admin", "member"] }],
  journeys: [{ name: "Create a task", steps: ["Open board", "Click new", "Save"] }],
  requirements: [
    { id: "R1", text: "Members can create tasks", priority: "must" },
    { id: "R2", text: "Admins can invite members", priority: "should" },
  ],
};

export const validPlan = {
  features: [
    { id: "F1", title: "Tasks", description: "Task CRUD", requirementIds: ["R1"] },
    { id: "F2", title: "Invites", description: "Invite members", requirementIds: ["R2"] },
  ],
  epics: [
    { id: "E1", title: "Core", featureIds: ["F1"] },
    { id: "E2", title: "Teams", featureIds: ["F2"] },
  ],
  phases: [{ name: "MVP", epicIds: ["E1", "E2"] }],
};

export function put(root: string, rel: string, content: string | object): void {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

export const DRAFT = ".mvpb/draft";
