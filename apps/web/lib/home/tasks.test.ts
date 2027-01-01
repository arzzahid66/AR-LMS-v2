import { describe, expect, it } from "vitest";
import { parentTasks, teacherTasks } from "./tasks";

describe("teacher home daily tasks", () => {
  it("offers diary, parent messages and timetable in daily order when all doors open", () => {
    const tasks = teacherTasks({ diary: true, messages: true, timetable: true });
    expect(tasks.map((t) => t.key)).toEqual(["writeDiary", "teacherMessages", "myTimetable"]);
    expect(tasks.map((t) => t.href)).toEqual(["/teacher/diary", "/teacher/chat", "/teacher/timetable"]);
  });

  it("never offers a door this login cannot open (flags/permissions off)", () => {
    expect(teacherTasks({ diary: false, messages: false, timetable: false })).toEqual([]);
    expect(teacherTasks({ diary: false, messages: true, timetable: false }).map((t) => t.key)).toEqual(["teacherMessages"]);
  });
});

describe("parent home daily tasks", () => {
  it("offers message, pay online and ask-for-leave, keeping this child on child doors", () => {
    const tasks = parentTasks({ messageTeacher: true, payFees: true, applyLeave: true }, "child-1");
    expect(tasks.map((t) => t.key)).toEqual(["parentMessage", "payFees", "applyLeave"]);
    expect(tasks.map((t) => t.href)).toEqual([
      "/parent/chat?child=child-1",
      "/parent/fees/online?child=child-1",
      "/parent/attendance/leave?child=child-1",
    ]);
  });

  it("never offers a door this school has switched off", () => {
    expect(parentTasks({ messageTeacher: false, payFees: false, applyLeave: false }, "child-1")).toEqual([]);
    expect(parentTasks({ messageTeacher: false, payFees: false, applyLeave: true }, "child-1").map((t) => t.key)).toEqual([
      "applyLeave",
    ]);
  });
});
