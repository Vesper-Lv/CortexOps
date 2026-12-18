import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  createPracticeTask,
  listTasks,
  promoteMemoToTask,
  updateTask
} from "@/server/services/tasks";

describe("promoteMemoToTask", () => {
  const createdMemoIds: string[] = [];
  const createdTaskIds: string[] = [];

  afterEach(async () => {
    for (const taskId of createdTaskIds.splice(0)) {
      await prisma.task.deleteMany({ where: { id: taskId } });
    }
    for (const memoId of createdMemoIds.splice(0)) {
      await prisma.memo.deleteMany({ where: { id: memoId } });
      await prisma.auditLog.deleteMany({ where: { entityType: "memo", entityId: memoId } });
    }
  });

  it("creates a task, deletes the memo, and writes an audit log", async () => {
    const memo = await prisma.memo.create({
      data: { text: "Follow up on reading pack", sourceContext: "manual", linkedSignalId: "sig-1" }
    });
    createdMemoIds.push(memo.id);

    const taskId = await promoteMemoToTask(memo.id);
    createdTaskIds.push(taskId);

    const deletedMemo = await prisma.memo.findUnique({ where: { id: memo.id } });
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: "memo", entityId: memo.id, action: "promote_to_task" }
    });

    expect(deletedMemo).toBeNull();
    expect(task).toMatchObject({
      title: "Follow up on reading pack",
      origin: "memo",
      status: "inbox",
      linkedSignalId: "sig-1",
      description: "from: manual"
    });
    expect(audit?.toValue).toBe(taskId);
  });

  it("throws when memo is missing", async () => {
    await expect(promoteMemoToTask("missing-memo-id")).rejects.toThrow("memo not found");
  });
});

describe("updateTask", () => {
  const createdTaskIds: string[] = [];

  afterEach(async () => {
    for (const taskId of createdTaskIds.splice(0)) {
      await prisma.task.deleteMany({ where: { id: taskId } });
      await prisma.auditLog.deleteMany({ where: { entityType: "task", entityId: taskId } });
    }
  });

  it("updates title, description, and priority", async () => {
    const task = await prisma.task.create({
      data: {
        title: "Initial title",
        description: "old",
        origin: "manual",
        status: "inbox",
        priority: "P1"
      }
    });
    createdTaskIds.push(task.id);

    await updateTask(task.id, {
      title: "  Revised title  ",
      description: "Detailed acceptance criteria",
      priority: "P0"
    });

    const updated = await prisma.task.findUnique({ where: { id: task.id } });
    expect(updated).toMatchObject({
      title: "Revised title",
      description: "Detailed acceptance criteria",
      priority: "P0"
    });

    const audit = await prisma.auditLog.findFirst({
      where: { entityType: "task", entityId: task.id, action: "update_fields" }
    });
    expect(audit).not.toBeNull();
  });

  it("rejects empty title", async () => {
    const task = await prisma.task.create({
      data: { title: "Keep me", origin: "manual", status: "inbox" }
    });
    createdTaskIds.push(task.id);

    await expect(updateTask(task.id, { title: "   " })).rejects.toThrow(
      "task title cannot be empty"
    );
  });
});

describe("listTasks", () => {
  const createdTaskIds: string[] = [];

  afterEach(async () => {
    for (const taskId of createdTaskIds.splice(0)) {
      await prisma.task.deleteMany({ where: { id: taskId } });
    }
  });

  it("returns tasks ordered by newest first", async () => {
    const older = await prisma.task.create({
      data: {
        title: "Older task",
        origin: "manual",
        status: "inbox",
        createdAt: new Date("2026-01-01")
      }
    });
    const newer = await prisma.task.create({
      data: {
        title: "Newer task",
        origin: "memo",
        status: "inbox",
        createdAt: new Date("2026-06-01")
      }
    });
    createdTaskIds.push(older.id, newer.id);

    const tasks = await listTasks();

    expect(tasks.filter((task) => createdTaskIds.includes(task.id)).map((task) => task.id)).toEqual([newer.id, older.id]);
  });
});

describe("createPracticeTask", () => {
  const createdTaskIds: string[] = [];

  afterEach(async () => {
    for (const taskId of createdTaskIds.splice(0)) {
      await prisma.task.deleteMany({ where: { id: taskId } });
      await prisma.auditLog.deleteMany({ where: { entityType: "task", entityId: taskId } });
    }
  });

  it("creates today Task and is idempotent for same date+index", async () => {
    const first = await createPracticeTask({
      date: "2026-07-14",
      practiceIndex: 0,
      title: "Practice A",
      body: "步骤：1) open docs 2) write note；验收：有结论"
    });
    createdTaskIds.push(first.taskId);
    expect(first.created).toBe(true);

    const second = await createPracticeTask({
      date: "2026-07-14",
      practiceIndex: 0,
      title: "Practice A again",
      body: "ignored"
    });
    expect(second.created).toBe(false);
    expect(second.taskId).toBe(first.taskId);

    const task = await prisma.task.findUnique({ where: { id: first.taskId } });
    expect(task).toMatchObject({
      origin: "practice",
      status: "today",
      title: "Practice A"
    });
    expect(task?.description).toContain("[practice:2026-07-14:0]");
    expect(task?.description).toContain("验收");
  });
});
