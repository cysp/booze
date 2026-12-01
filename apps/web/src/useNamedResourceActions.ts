import { useRef, useState } from "react";

import type { MutationCompletion } from "./useCatalogue.ts";

type NamedResourceKind = "location" | "site";

type NamedResourceDefinition = {
  readonly collectionPath: string;
  readonly deleteSuccessMessage: string;
  readonly label: string;
  readonly title: string;
};

const definitions = {
  location: {
    collectionPath: "/api/storage-locations",
    deleteSuccessMessage: "Location deleted. Bottles stayed in the site without a location.",
    label: "location",
    title: "Location",
  },
  site: {
    collectionPath: "/api/sites",
    deleteSuccessMessage: "Site deleted.",
    label: "site",
    title: "Site",
  },
} as const satisfies Record<NamedResourceKind, NamedResourceDefinition>;

export type NamedResourceEditor = {
  readonly id: string;
  readonly name: string;
  readonly error?: string;
};

type RenameState = { readonly editor: NamedResourceEditor | null } & (
  | { readonly phase: "ready" }
  | { readonly phase: "saving"; readonly submitted: NamedResourceEditor }
);

export type NamedResourceActions = {
  readonly editor: NamedResourceEditor | null;
  readonly savingRename: NamedResourceEditor | null;
  readonly beginRename: (id: string, name: string) => void;
  readonly cancelRename: () => void;
  readonly remove: (id: string) => Promise<boolean>;
  readonly saveRename: () => Promise<boolean>;
  readonly setRename: (name: string) => void;
};

export function useNamedResourceActions({
  completeMutation,
  getAuthHeaders,
  kind,
  setStatus,
}: {
  readonly completeMutation: (completion: MutationCompletion) => Promise<void>;
  readonly getAuthHeaders: () => Promise<Record<string, string>>;
  readonly kind: NamedResourceKind;
  readonly setStatus: (status: string) => void;
}): NamedResourceActions {
  const [rename, renderRename] = useState<RenameState>({ phase: "ready", editor: null });
  // Event handlers can run again before React commits the updated editor.
  const current = useRef(rename);
  const definition = definitions[kind];

  function setRenameState(next: RenameState): void {
    current.current = next;
    renderRename(next);
  }

  function setEditor(editor: NamedResourceEditor | null): void {
    setRenameState({ ...current.current, editor });
  }

  function beginRename(id: string, name: string): void {
    setEditor({ id, name });
  }

  function cancelRename(): void {
    setEditor(null);
  }

  function setRename(name: string): void {
    const { editor } = current.current;
    if (editor !== null) setEditor({ id: editor.id, name });
  }

  async function saveRename(): Promise<boolean> {
    const { editor, phase } = current.current;
    if (editor === null || phase === "saving") return false;
    if (editor.name.trim() === "") {
      setStatus(`Enter a ${definition.label} name before saving.`);
      setEditor({ ...editor, error: `${definition.title} name is required.` });
      return false;
    }
    const submitted = { id: editor.id, name: editor.name };
    setRenameState({ phase: "saving", submitted, editor: submitted });
    setStatus(`Updating ${definition.label}...`);
    try {
      const error = await patchName(submitted);
      if (current.current.editor === submitted) {
        setEditor(error === null ? null : { ...submitted, error });
      }
      if (error !== null) return false;
      await completeMutation({
        refresh: "catalogue",
        successMessage: `${definition.title} updated.`,
      });
      return true;
    } finally {
      setRenameState({ phase: "ready", editor: current.current.editor });
    }
  }

  async function patchName(editor: NamedResourceEditor): Promise<string | null> {
    try {
      const response = await fetch(
        `${definition.collectionPath}/${encodeURIComponent(editor.id)}`,
        {
          method: "PATCH",
          headers: jsonHeaders(await getAuthHeaders()),
          body: JSON.stringify({ name: editor.name }),
        },
      );
      if (response.ok) return null;
      setStatus(`${definition.title} was not updated.`);
      return `${definition.title} was not updated. Try again.`;
    } catch {
      return `${definition.title} was not updated. Check your connection and try again.`;
    }
  }

  async function remove(id: string): Promise<boolean> {
    setStatus(`Deleting ${definition.label}...`);
    const response = await fetch(`${definition.collectionPath}/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: await getAuthHeaders(),
    });
    if (!response.ok) {
      setStatus(`${definition.title} was not deleted.`);
      return false;
    }
    await completeMutation({
      refresh: "catalogue",
      successMessage: definition.deleteSuccessMessage,
    });
    return true;
  }

  return {
    editor: rename.editor,
    savingRename: rename.phase === "saving" ? rename.submitted : null,
    beginRename,
    cancelRename,
    remove,
    saveRename,
    setRename,
  };
}

function jsonHeaders(authHeaders: Record<string, string>): Record<string, string> {
  return { "content-type": "application/json", ...authHeaders };
}
