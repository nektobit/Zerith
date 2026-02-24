<script setup lang="ts">
import { computed, ref } from "vue";

import { useZero, useZeroQuery } from "../framework/zero-vue";
import { namedMutators } from "../zero/mutators";
import { namedQueries } from "../zero/queries";

type TaskStatus = "open" | "done" | "all";

const zero = useZero();
const filter = ref<TaskStatus>("all");
const selectedTaskId = ref<string>("");
const titleInput = ref("");
const errorMessage = ref<string | null>(null);

const tasksQuery = computed(() =>
  namedQueries.tasks.list({
    status: filter.value,
    limit: 200,
    cursor: null,
  }),
);

const selectedTaskQuery = computed(() =>
  selectedTaskId.value.length > 0 ? namedQueries.tasks.byId({ id: selectedTaskId.value }) : null,
);

const tasks = useZeroQuery<Array<{ id: string; title: string; done: boolean; updatedAt: number }>>(tasksQuery);
const taskItems = computed(() => tasks.data.value ?? []);

const selectedTask = useZeroQuery<{ id: string; title: string; done: boolean }>(selectedTaskQuery);

async function runMutation<T>(fn: () => Promise<T>): Promise<void> {
  try {
    errorMessage.value = null;
    await fn();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "Unknown mutation error";
  }
}

async function createTask(): Promise<void> {
  const nextTitle = titleInput.value.trim();
  if (!nextTitle) {
    errorMessage.value = "Title cannot be empty";
    return;
  }

  await runMutation(async () => {
    const result = zero.mutate(namedMutators.task.create({
      title: nextTitle,
      clientId: crypto.randomUUID(),
    }));
    await result.client;
    titleInput.value = "";
  });
}

async function renameTask(id: string): Promise<void> {
  const nextTitle = window.prompt("New title", "")?.trim();
  if (!nextTitle) {
    return;
  }

  await runMutation(async () => {
    const result = zero.mutate(namedMutators.task.rename({
      id,
      title: nextTitle,
      clientId: crypto.randomUUID(),
    }));
    await result.client;
  });
}

async function completeTask(id: string, done: boolean): Promise<void> {
  await runMutation(async () => {
    const result = zero.mutate(namedMutators.task.complete({
      id,
      done,
      clientId: crypto.randomUUID(),
    }));
    await result.client;
  });
}
</script>

<template>
  <main class="layout">
    <section class="panel">
      <header class="row">
        <h1>Local-First Module: Task</h1>
        <select v-model="filter" aria-label="Filter tasks">
          <option value="all">all</option>
          <option value="open">open</option>
          <option value="done">done</option>
        </select>
      </header>

      <div class="row">
        <input v-model="titleInput" placeholder="New task title" />
        <button type="button" @click="createTask">Create</button>
      </div>

      <p v-if="errorMessage" class="error">{{ errorMessage }}</p>

      <ul class="list">
        <li v-for="item in taskItems" :key="item.id" class="item">
          <button type="button" class="link" @click="selectedTaskId = item.id">{{ item.title }}</button>
          <div class="actions">
            <button type="button" @click="renameTask(item.id)">Rename</button>
            <button type="button" @click="completeTask(item.id, !item.done)">
              {{ item.done ? "Reopen" : "Complete" }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <section class="panel">
      <h2>Selected Task</h2>
      <p v-if="selectedTask.data && selectedTask.data.id">
        {{ selectedTask.data.title }}
      </p>
      <p v-else>Pick a task to inspect `tasks.byId`.</p>
    </section>
  </main>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 1rem;
  min-height: 100vh;
  padding: 1rem;
  background: linear-gradient(180deg, #f5f7fa 0%, #e7edf5 100%);
  color: #172032;
}

.panel {
  border-radius: 0.75rem;
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 10px 24px rgba(20, 32, 52, 0.08);
  padding: 1rem;
}

.row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 0.75rem;
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.5rem;
}

.item {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  align-items: center;
  border: 1px solid #d6e0f0;
  border-radius: 0.5rem;
  padding: 0.5rem;
}

.actions {
  display: flex;
  gap: 0.4rem;
}

.link {
  border: none;
  background: transparent;
  color: #0f2d6f;
  text-align: left;
  cursor: pointer;
}

.error {
  color: #8b1122;
}

@media (max-width: 900px) {
  .layout {
    grid-template-columns: 1fr;
  }
}
</style>
