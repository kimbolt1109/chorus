import { LessonSchema, ReflectionSchema, type Lesson, type Reflection } from "@chorus/core";
import { z } from "zod";

import type { Store, StoreReader } from "@/domain/persistence/store.js";

export const PLAYBOOK_LESSONS_KEY = "playbook.lessons";
export const PLAYBOOK_REFLECTIONS_KEY = "playbook.reflections";
/** Beyond this the oldest retired lessons are forgotten first. */
export const LESSON_LIMIT = 200;
export const REFLECTION_LIMIT = 20;

const LESSONS = z.array(LessonSchema);
const REFLECTIONS = z.array(ReflectionSchema);

/** The playbook's two lists, each replaced as a whole inside one transaction. Newest first. */
export class PlaybookStore {
  constructor(private readonly store: Store) {}

  lessons(): Lesson[] {
    return readLessons(this.store);
  }

  reflections(): Reflection[] {
    return this.store.getValue(PLAYBOOK_REFLECTIONS_KEY, REFLECTIONS) ?? [];
  }

  updateLessons(change: (lessons: Lesson[]) => Lesson[]): Lesson[] {
    return this.store.transaction((tx) => {
      const next = trimLessons(change(readLessons(tx)));
      tx.setValue(PLAYBOOK_LESSONS_KEY, next);
      return next;
    });
  }

  saveReflection(reflection: Reflection): void {
    this.store.transaction((tx) => {
      const current = tx.getValue(PLAYBOOK_REFLECTIONS_KEY, REFLECTIONS) ?? [];
      const others = current.filter((entry) => entry.id !== reflection.id);
      const next = [reflection, ...others].sort((a, b) => b.at.localeCompare(a.at));
      tx.setValue(PLAYBOOK_REFLECTIONS_KEY, next.slice(0, REFLECTION_LIMIT));
    });
  }
}

function readLessons(reader: Pick<StoreReader, "getValue">): Lesson[] {
  return reader.getValue(PLAYBOOK_LESSONS_KEY, LESSONS) ?? [];
}

function trimLessons(lessons: Lesson[]): Lesson[] {
  const excess = lessons.length - LESSON_LIMIT;
  if (excess <= 0) return lessons;
  const forgotten = new Set(
    lessons
      .filter((lesson) => lesson.status === "retired")
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, excess)
      .map((lesson) => lesson.id),
  );
  return lessons.filter((lesson) => !forgotten.has(lesson.id));
}
