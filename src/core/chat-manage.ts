import { z } from "zod";
import { planProblem, planSummary, planWarning, normalizeSkip, skippedFamilies } from "../shared/attack-plan";
import { previewLines, restoreWarning, restoredLines } from "../shared/backup";
import { pentestsOutside, settingsOutside, type ChatActions, type ChatScope, type PreparedAction } from "./chat-tools";

/**
 * The Run / Cancel cards for backups, skills, the window's look, a pentest's test accounts and its attack plan.
 * Nothing here starts or resumes a run, and no saved username, password or one-time-code secret is read: what a test account
 * signs in with is typed by the person on the card and goes from there to the pentest, never to the model or the chat's file.
 */

/** What the person types on a test account's card. */
export interface CardSecrets { username?: string; password?: string; totpSecret?: string }

const restorePayload = z.object({ name: z.string().min(1).max(200) }).strict();
const skillsPayload = z.object({ on: z.array(z.string()), off: z.array(z.string()) }).strict();
const appearancePayload = z.object({ theme: z.enum(["system", "light", "dark"]).optional(), language: z.enum(["en", "fr", "es", "de", "zh"]).optional() }).strict();
const accountPayload = z.object({
  id: z.string().min(1), revision: z.string(), account: z.number().int().min(0), remove: z.boolean(),
  label: z.string().optional(), role: z.string().optional(), fields: z.array(z.enum(["username", "password", "totpSecret"])),
}).strict();
const planPayload = z.object({ id: z.string().min(1), revision: z.string(), skip: z.array(z.string()) }).strict();

const names = (value: unknown) => [...new Set(String(value ?? "").split(/[\s,]+/).filter(Boolean))];

export const manageTools = ["restore_backup", "set_skills", "set_appearance", "manage_test_account", "set_attack_plan"] as const;

export async function prepareManage(actions: ChatActions, tool: string, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (tool === "manage_test_account" || tool === "set_attack_plan") {
    if (scope) throw pentestsOutside(scope);
  } else if (scope) throw settingsOutside(scope);
  if (tool === "restore_backup") {
    if (!actions.backups) throw new Error("Backups are not available here.");
    const { name } = restorePayload.parse({ name: a.name });
    const info = await actions.backups.inspect(name), { directory } = await actions.backups.list();
    return { tool, title: `Restore the backup ${name}`, detail: [...previewLines(info), restoreWarning(directory)], payload: { name } };
  }
  if (tool === "set_skills") {
    if (!actions.pentests.skills) throw new Error("Skills are not available here.");
    const known = (await actions.pentests.skills()).skills;
    const on = names(a.turn_on), off = names(a.turn_off);
    const unknown = [...on, ...off].filter(name => !known.some(skill => skill.name === name));
    if (unknown.length) throw new Error(`No skill has that name: ${unknown.slice(0, 5).join(", ")}. Use list_skills.`);
    if (on.some(name => off.includes(name))) throw new Error("A skill can't be turned on and off at once.");
    const payload = {
      on: on.filter(name => known.some(skill => skill.name === name && !skill.enabled)),
      off: off.filter(name => known.some(skill => skill.name === name && skill.enabled)),
    };
    if (!payload.on.length && !payload.off.length) throw new Error("Nothing to change: those skills are already set that way.");
    return {
      tool, title: "Change the pentest skills",
      detail: [...(payload.on.length ? [`Turned on: ${payload.on.join(", ")}`] : []), ...(payload.off.length ? [`Turned off: ${payload.off.join(", ")}`] : []), "Applies to runs started or resumed from now on."],
      payload,
    };
  }
  if (tool === "set_appearance") {
    const payload = appearancePayload.parse({ ...(a.theme !== "unchanged" ? { theme: a.theme } : {}), ...(a.language !== "unchanged" ? { language: a.language } : {}) });
    if (!payload.theme && !payload.language) throw new Error("Nothing to change: name a theme or a language.");
    return {
      tool, title: "Change the look of this window",
      detail: [...(payload.theme ? [`Theme: ${payload.theme}`] : []), ...(payload.language ? [`Language: ${payload.language}`] : []), "Kept in this browser. The page reloads."],
      payload,
    };
  }
  const { pentest } = await actions.pentests.get(String(a.pentest_id));
  if (tool === "set_attack_plan") {
    const skip = normalizeSkip(a.leave_out as string[]), before = skippedFamilies(pentest);
    if (skip.join() === before.join()) throw new Error("Nothing to change: the attack plan is already that.");
    const problem = planProblem(skip, pentest.workers);
    if (problem) throw new Error(problem);
    const warning = planWarning(skip);
    return {
      tool, title: `Change the attack plan of ${pentest.name}`,
      detail: [`Before: ${planSummary(before)}`, `After: ${planSummary(skip)}`, ...(warning ? [warning] : [])],
      payload: { id: pentest.id, revision: pentest.updatedAt, skip },
    };
  }
  const action = String(a.action), account = action === "add" ? 0 : Number(a.account);
  const old = account ? pentest.credentials[account - 1] : undefined;
  if (action !== "add" && !old) throw new Error("There is no test account with that number. get_pentest lists them in order, the first being 1.");
  if (action === "add" && pentest.credentials.length >= 10) throw new Error("A pentest has at most 10 test accounts.");
  const label = String(a.label ?? "").trim(), role = String(a.role ?? "").trim();
  const signIn = action === "add" || (action === "edit" && Boolean(a.change_sign_in));
  const fields = signIn ? ["username" as const, "password" as const, ...(a.one_time_code ? ["totpSecret" as const] : [])] : [];
  if (action === "edit" && !label && !role && !fields.length) throw new Error("Nothing to change.");
  const described = (entry: { label: string; role: string }) => `${entry.label || "no label"} (${entry.role || "no role"})`;
  return {
    tool,
    title: `${action === "add" ? "Add a test account to" : action === "edit" ? "Edit a test account of" : "Remove a test account from"} ${pentest.name}`,
    detail: [
      ...(old ? [`Account: ${account}, ${described(old)}`] : []),
      ...(action !== "remove" && label ? [`Label: ${label}`] : []), ...(action !== "remove" && role ? [`Role: ${role}`] : []),
      ...(signIn ? ["You type the sign-in on this card. It is saved with the pentest on this computer; the Assistant and the chat never get it."] : []),
      ...(action === "edit" && signIn && old?.totp && !a.one_time_code ? ["Its one-time-code secret is kept."] : []),
      ...(action === "remove" ? ["Its username, password and one-time-code secret are erased. This can't be undone."] : []),
    ],
    payload: { id: pentest.id, revision: pentest.updatedAt, account, remove: action === "remove", ...(label ? { label } : {}), ...(role ? { role } : {}), fields },
  };
}

export async function performManage(actions: ChatActions, tool: string, payload: Record<string, unknown>, secrets: CardSecrets = {}): Promise<{ result: string; link?: string }> {
  if (tool === "restore_backup") {
    if (!actions.backups) throw new Error("Backups are not available here.");
    const report = await actions.backups.restore(restorePayload.parse(payload).name);
    return { result: `${restoredLines(report).join(" ")} Reload the dashboard to see the restored data.`, link: "#/settings/data" };
  }
  if (tool === "set_skills") {
    const { on, off } = skillsPayload.parse(payload);
    const current = (await actions.getSettings()).skillsOff ?? [];
    await actions.updateSettings({ skillsOff: [...current, ...off].filter(name => !on.includes(name)) });
    return { result: "Updated the skills.", link: "#/settings/skills" };
  }
  // The window that ran the card applies it (web/src/pages/HomePage.tsx): the choice lives in that browser, not here.
  if (tool === "set_appearance") {
    appearancePayload.parse(payload);
    return { result: "Changed the look of this window." };
  }
  if (tool === "set_attack_plan") {
    const { id, revision, skip } = planPayload.parse(payload);
    const { pentest } = await actions.pentests.get(id);
    if (pentest.updatedAt !== revision) throw new Error(`${pentest.name} was changed after this card was shown. Ask again for a new card.`);
    await actions.pentests.update(id, { attackPlan: { skip: normalizeSkip(skip) } });
    return { result: "Saved the attack plan.", link: `#/pentests/${encodeURIComponent(id)}/settings` };
  }
  const { id, fields, ...change } = accountPayload.parse(payload);
  if (!actions.pentests.changeAccount) throw new Error("Test accounts are not available here.");
  const missing = fields.filter(field => !secrets[field]?.trim());
  if (missing.length) throw new Error("Fill in every field of the card, then ask again for a new card.");
  const signIn = fields.length ? { username: secrets.username!, password: secrets.password!, ...(fields.includes("totpSecret") ? { totpSecret: secrets.totpSecret! } : {}) } : undefined;
  await actions.pentests.changeAccount(id, { ...change, ...(signIn ? { signIn } : {}) });
  return { result: "Saved the test accounts.", link: `#/pentests/${encodeURIComponent(id)}/settings` };
}
