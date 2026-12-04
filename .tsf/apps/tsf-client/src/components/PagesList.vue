<script setup lang="ts">
// The left side: the list. Folders and pages as a file tree. Click a folder to open or close it, a page to show it in the
// center. Double-click to rename. Drag onto a folder to move into it, or onto the head to move to the top of the list.
import { computed, nextTick, ref, watch } from "vue";
import { ChevronRight, FileText, Folder, FolderOpen, X } from "@lucide/vue";
import NavItems from "./NavItems.vue";
import BarPulse from "./BarPulse.vue";
import {
  ask,
  createFolder,
  deleteFolder,
  deletePage,
  factory,
  moveFolder,
  movePage,
  openPage,
  renameFolder,
  renamePage,
  ui,
} from "../lib/store";

interface Row {
  kind: "folder" | "page";
  id: string;
  title: string;
  depth: number;
  open: boolean;
}

const rows = computed(() => {
  const state = factory.value;
  if (!state) return [];
  const out: Row[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of state.folders.filter((f) => f.parent === parent)) {
      const open = ui.openFolders.includes(f.id);
      out.push({ kind: "folder", id: f.id, title: f.title, depth, open });
      if (open) walk(f.id, depth + 1);
    }
    for (const p of state.pages.filter((p) => p.folder === parent)) out.push({ kind: "page", id: p.id, title: p.title, depth, open: false });
  };
  walk(null, 0);
  return out;
});

function click(row: Row) {
  if (row.kind === "page") return openPage(row.id);
  ui.openFolders = row.open ? ui.openFolders.filter((f) => f !== row.id) : [...ui.openFolders, row.id];
}

// ---------------------------------------------------------------- rename and create

const editing = ref<string>();
const draft = ref("");
const input = ref<HTMLInputElement[]>();
const newFolder = ref<HTMLInputElement>();

/** Rename a row, or with id "" name a new folder. */
async function edit(id: string, title: string) {
  editing.value = id;
  draft.value = title;
  await nextTick();
  (id === "" ? newFolder.value : input.value?.[0])?.select();
}
// The New folder item, from whichever nav bar holds it.
watch(
  () => ui.newFolder,
  () => void edit("", ""),
);
async function finish(row?: Row) {
  const title = draft.value.trim();
  const id = editing.value;
  if (id === undefined) return;
  editing.value = undefined;
  if (!title) return;
  if (id === "") await createFolder(title);
  else if (row && title !== row.title) await (row.kind === "page" ? renamePage(row.id, title) : renameFolder(row.id, title));
}

async function remove(row: Row) {
  const ok = await ask(
    row.kind === "page"
      ? { title: "Delete this page?", message: `"${row.title}" goes away. The agent can build it again.`, confirm: "Delete", danger: true }
      : { title: "Delete this folder?", message: `"${row.title}" and everything inside it go away.`, confirm: "Delete", danger: true },
  );
  if (ok) await (row.kind === "page" ? deletePage(row.id) : deleteFolder(row.id));
}

// ---------------------------------------------------------------- drag to move

const dragged = ref<Row>();
const target = ref<string | null>();

function start(e: DragEvent, row: Row) {
  dragged.value = row;
  e.dataTransfer?.setData("text/plain", row.id);
}
function over(e: DragEvent, folder: string | null) {
  if (!dragged.value || dragged.value.id === folder) return;
  e.preventDefault();
  target.value = folder;
}
async function drop(folder: string | null) {
  const row = dragged.value;
  dragged.value = undefined;
  target.value = undefined;
  if (!row || row.id === folder) return;
  await (row.kind === "page" ? movePage(row.id, folder) : moveFolder(row.id, folder));
  if (folder && !ui.openFolders.includes(folder)) ui.openFolders.push(folder);
}
</script>

<template>
  <div class="list">
    <div class="list-head" :class="{ drop: target === null }" @dragover="over($event, null)" @dragleave="target = undefined" @drop="drop(null)">
      <BarPulse panel="list" />
      <span class="title">Pages</span>
      <NavItems bar="pages" />
    </div>
    <div class="tree" role="tree" aria-label="Pages">
      <div v-if="editing === ''" class="tree-row" style="--depth: 0">
        <Folder :size="15" />
        <input
          ref="newFolder"
          v-model="draft"
          placeholder="Folder name"
          aria-label="Folder name"
          @keydown.enter.prevent="finish()"
          @keydown.esc.prevent.stop="editing = undefined"
          @blur="finish()"
        />
      </div>
      <button
        v-for="row in rows"
        :key="`${row.kind}:${row.id}`"
        class="tree-row"
        :class="{
          on: row.kind === 'page' && row.id === ui.activePage,
          updated: row.kind === 'page' && ui.updated.includes(row.id),
          drop: row.kind === 'folder' && target === row.id,
        }"
        :style="{ '--depth': row.depth }"
        role="treeitem"
        :aria-expanded="row.kind === 'folder' ? row.open : undefined"
        draggable="true"
        @click="click(row)"
        @dblclick="edit(row.id, row.title)"
        @dragstart="start($event, row)"
        @dragend="dragged = undefined; target = undefined"
        @dragover="row.kind === 'folder' && over($event, row.id)"
        @dragleave="target = undefined"
        @drop="row.kind === 'folder' && drop(row.id)"
      >
        <ChevronRight v-if="row.kind === 'folder'" :size="14" class="chev" :class="{ open: row.open }" />
        <span v-else class="chev" />
        <component :is="row.kind === 'page' ? FileText : row.open ? FolderOpen : Folder" :size="15" />
        <input
          v-if="editing === row.id"
          ref="input"
          v-model="draft"
          :aria-label="`${row.kind === 'page' ? 'Page' : 'Folder'} title`"
          @keydown.enter.prevent="finish(row)"
          @keydown.esc.prevent.stop="editing = undefined"
          @blur="finish(row)"
          @click.stop
        />
        <span v-else class="name">{{ row.title }}</span>
        <span v-if="row.kind === 'page' && ui.updated.includes(row.id)" class="unread-dot" title="Changed since you last looked" />
        <span class="close" role="button" :aria-label="`Delete ${row.kind}`" @click.stop="remove(row)"><X :size="13" /></span>
      </button>
      <p v-if="!rows.length && editing !== ''" class="tree-empty">Pages the agent builds show up here.</p>
    </div>
  </div>
</template>
