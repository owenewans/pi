// provides questions, tasks and continuous goals on the current session branch.
import { truncateToWidth } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";

const tasksSchema = Type.Array(
	Type.Object({
		text: Type.String({ minLength: 1 }),
		state: Type.Union([Type.Literal("pending"), Type.Literal("active"), Type.Literal("done")]),
	}),
);

const terminalStatus = Type.Union([Type.Literal("completed"), Type.Literal("blocked")]);
const taskSchema = Type.String({ minLength: 1 });
const goalSchema = Type.Union([
	Type.Object({ task: taskSchema, status: Type.Union([Type.Literal("active"), Type.Literal("paused")]) }),
	Type.Object({ task: taskSchema, status: terminalStatus, reason: Type.String({ minLength: 1 }) }),
]);
const legacyGoalSchema = Type.Object({ task: taskSchema, active: Type.Boolean() });
const goalTool = "update_goal";

export default function workflowExtension(pi: ExtensionAPI): void {
	let goal: Static<typeof goalSchema> | undefined;
	const deactivateTool = (tool: string) => {
		const active = pi.getActiveTools();
		if (active.includes(tool)) pi.setActiveTools(active.filter((name) => name !== tool));
	};
	const drawGoal = (ctx: ExtensionContext) => {
		const status = goal?.status;
		const terminal = status === "completed" || status === "blocked";
		const label = `goal: ${status}`;
		ctx.ui.setStatus("goal", status === "active" ? "goal" : terminal && ctx.mode !== "tui" ? label : undefined);
		if (terminal && ctx.mode === "tui") {
			ctx.ui.setWidget(
				"goal",
				(_tui, theme) => ({
					invalidate() {},
					render: (width) => [theme.fg(status === "blocked" ? "error" : "success", truncateToWidth(label, width))],
				}),
				{ placement: "belowEditor" },
			);
		} else ctx.ui.setWidget("goal", undefined);
	};
	const saveGoal = (ctx: ExtensionContext) => {
		pi.appendEntry("goal", { ...goal });
		drawGoal(ctx);
	};
	const pauseGoal = (ctx: ExtensionContext) => {
		if (goal?.status !== "active") return;
		goal = { task: goal.task, status: "paused" };
		saveGoal(ctx);
	};
	let tasks: { text: string; state: "pending" | "active" | "done" }[] = [];
	const draw = (ctx: ExtensionContext) => {
		ctx.ui.setWidget(
			"tasks",
			tasks.length
				? tasks.map((task) => {
						let marker = " ";
						if (task.state === "active") marker = ">";
						else if (task.state === "done") marker = "x";
						return `[${marker}] ${task.text}`;
					})
				: undefined,
		);
	};
	const restore = (_event: unknown, ctx: ExtensionContext) => {
		tasks = [];
		goal = undefined;
		deactivateTool(goalTool);
		if (!ctx.hasUI) deactivateTool("ask");
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom") continue;
			if (entry.customType === "tasks" && Check(tasksSchema, entry.data)) tasks = entry.data;
			if (entry.customType !== "goal") continue;
			if (Check(goalSchema, entry.data)) goal = { ...entry.data };
			else if (Check(legacyGoalSchema, entry.data))
				goal = { task: entry.data.task, status: entry.data.active ? "active" : "paused" };
		}
		// reopening a session or branch never starts requests.
		if (goal?.status === "active") pauseGoal(ctx);
		else drawGoal(ctx);
		draw(ctx);
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);
	pi.on("before_agent_start", () => {
		if (goal?.status !== "active") return;
		return {
			message: {
				customType: "goal-context",
				content: `Active goal: ${goal.task}\nWork within scope and verify results. Use update_goal with completed when the requested outcome is verified, or blocked when no useful work remains without input or a missing prerequisite. Then report what you verified or what is needed to resume. Keep going while useful work remains. Do not repeat completed actions.`,
				display: false,
			},
		};
	});
	pi.on("agent_before_settle", (event, ctx) => {
		if (goal?.status !== "active") return;
		if (event.outcome !== "completed") {
			pauseGoal(ctx);
			return;
		}
		if (event.continue || ctx.hasPendingMessages()) return;
		return {
			continue: true,
			entries: [
				...event.entries,
				{
					type: "custom_message",
					customType: "goal-continue",
					content: `Continue the authorized goal: ${goal.task}\nDo the next useful work within scope. Use update_goal when the outcome is verified or further work is blocked. Do not repeat completed actions.`,
					display: false,
				},
			],
		};
	});
	pi.on("agent_settled", (_event, ctx) => {
		pauseGoal(ctx);
		deactivateTool(goalTool);
	});
	pi.registerCommand("goal", {
		description: "Work continuously: /goal <task>, /goal resume; /stop to pause",
		handler: async (args, ctx) => {
			const task = args.trim();
			if (!task) {
				if (!goal) ctx.ui.notify("use /goal <task>", "info");
				else {
					const reason = "reason" in goal ? `\n${goal.reason}` : "";
					ctx.ui.notify(`${goal.status}: ${goal.task}${reason}`, goal.status === "blocked" ? "warning" : "info");
				}
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify("wait for current work to finish, or /stop before starting a goal", "error");
				return;
			}
			let objective = task;
			if (task === "resume") {
				if (!goal) {
					ctx.ui.notify("no goal to resume", "error");
					return;
				}
				if (goal.status === "completed") {
					ctx.ui.notify("goal already completed; use /goal <task> to start another", "info");
					return;
				}
				objective = goal.task;
			}
			const active = pi.getActiveTools();
			if (!active.includes(goalTool)) {
				pi.setActiveTools([...active, goalTool]);
				if (!pi.getActiveTools().includes(goalTool)) {
					ctx.ui.notify("/goal requires the update_goal tool", "error");
					return;
				}
			}
			goal = { task: objective, status: "active" };
			saveGoal(ctx);
			pi.sendUserMessage(objective, { deliverAs: "followUp" });
		},
	});
	pi.registerCommand("stop", {
		description: "Stop the goal and abort current work",
		handler: async (_args, ctx) => {
			pauseGoal(ctx);
			ctx.abort();
		},
	});
	pi.registerTool({
		name: goalTool,
		label: "Goal status",
		description:
			"End automatic continuation for the active goal. Report verified results for completed or explain what is needed to resume for blocked.",
		defaultActive: false,
		parameters: Type.Object({ status: terminalStatus, reason: Type.String({ minLength: 1, maxLength: 500 }) }),
		async execute(_id, params, signal, _update, ctx) {
			signal?.throwIfAborted();
			if (goal?.status !== "active") throw new Error("No active goal");
			const reason = params.reason.trim();
			if (!reason) throw new Error("Provide a result or blocker");
			goal = { task: goal.task, status: params.status, reason };
			saveGoal(ctx);
			return {
				content: [{ type: "text", text: `Goal ${goal.status}. Give the user a final report.` }],
				details: { status: goal.status, reason },
			};
		},
	});
	pi.registerTool({
		name: "todo",
		label: "Tasks",
		description: "Replace or display the task list. Tasks persist on the current session branch.",
		parameters: Type.Object({ items: Type.Optional(tasksSchema) }),
		async execute(_id, params, _signal, _update, ctx) {
			if (params.items) {
				tasks = params.items;
				pi.appendEntry("tasks", tasks);
			}
			draw(ctx);
			return {
				content: [
					{ type: "text", text: tasks.map((task) => `${task.state}: ${task.text}`).join("\n") || "no tasks" },
				],
				details: { items: tasks },
			};
		},
	});
	pi.registerTool({
		name: "ask",
		label: "Ask",
		description:
			"Ask the user clarification questions, including short questions, instead of asking in chat. Provide selectable choices when applicable. Ask only when a missing fact prevents correct work.",
		parameters: Type.Object({
			questions: Type.Array(
				Type.Object({ question: Type.String({ minLength: 1 }), choices: Type.Optional(Type.Array(Type.String())) }),
				{ minItems: 1 },
			),
		}),
		async execute(_id, params, signal, _update, ctx) {
			if (!ctx.hasUI) throw new Error("ask requires an interactive UI");
			const answers: { question: string; answer: string }[] = [];
			for (const question of params.questions) {
				signal?.throwIfAborted();
				let answer: string | undefined;
				if (question.choices?.length) {
					const custom = "Other (write an answer)";
					answer = await ctx.ui.select(question.question, [...question.choices, custom], { signal });
					if (answer === custom) answer = await ctx.ui.input(question.question, undefined, { signal });
				} else answer = await ctx.ui.input(question.question, undefined, { signal });
				signal?.throwIfAborted();
				if (answer === undefined) {
					pauseGoal(ctx);
					return {
						content: [
							{
								type: "text",
								text: "Questions cancelled. Wait for user input; do not repeat the questions automatically.",
							},
						],
						details: { status: "cancelled", answers },
					};
				}
				answers.push({ question: question.question, answer });
			}
			return {
				content: [{ type: "text", text: JSON.stringify(answers) }],
				details: { status: "answered", answers },
			};
		},
	});
}
