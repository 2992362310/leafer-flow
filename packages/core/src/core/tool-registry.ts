import type Editor from "../editor";
import type { ShapeLibraryGroup, ShapeLibraryItem } from "../tool-definitions";
import type { IEditorTool } from "../types";
import type {
  RegisteredToolContribution,
  ToolContribution,
  ToolToolbarGroup,
  ToolToolbarItem,
} from "../api/tool";

export class ToolRegistry {
  private editor: Editor;
  private contributions = new Map<string, RegisteredToolContribution>();

  constructor(editor: Editor) {
    this.editor = editor;
  }

  register(contribution: ToolContribution): RegisteredToolContribution {
    const existing = this.contributions.get(contribution.id);
    if (existing) {
      console.warn(
        `Tool id already registered: ${contribution.id} ` +
        `(existing plugin: ${existing.pluginId ?? "unknown"}, ignored plugin: ${contribution.pluginId ?? "unknown"})`,
      );
      return existing;
    }

    const tool = contribution.createTool();
    tool.init(this.editor);

    const registered: RegisteredToolContribution = {
      ...contribution,
      tool,
    };

    this.contributions.set(contribution.id, registered);
    return registered;
  }

  unregister(id: string): void {
    const contribution = this.contributions.get(id);
    if (!contribution) return;
    try {
      contribution.tool.cancel(() => undefined);
    } finally {
      this.contributions.delete(id);
    }
  }

  unregisterByPlugin(pluginId: string): void {
    const errors: unknown[] = [];
    this.contributions.forEach((contribution, id) => {
      if (contribution.pluginId === pluginId) {
        try {
          this.unregister(id);
        } catch (error) {
          errors.push(error);
        }
      }
    });
    if (errors.length) throw new AggregateError(errors, `Tool cleanup failed: ${pluginId}`);
  }

  get(id: string): IEditorTool | undefined {
    return this.contributions.get(id)?.tool;
  }

  getContribution(id: string): RegisteredToolContribution | undefined {
    return this.contributions.get(id);
  }

  has(id: string): boolean {
    return this.contributions.has(id);
  }

  list(): RegisteredToolContribution[] {
    return [...this.contributions.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  listByPlugin(pluginId: string): RegisteredToolContribution[] {
    return this.list().filter((contribution) => contribution.pluginId === pluginId);
  }

  listLibraryTools() {
    return this.list().filter((contribution) => contribution.library);
  }

  getShapeLibraryGroups(): ShapeLibraryGroup[] {
    const groups = new Map<string, { title: string; items: ShapeLibraryItem[] }>();

    this.listLibraryTools().forEach((contribution) => {
      const { library } = contribution;
      if (!library) return;

      const group = groups.get(library.groupId) ?? {
        title: library.groupTitle ?? library.groupId,
        items: [],
      };
      group.items.push({
        tool: contribution.id,
        icon: library.icon,
        label: contribution.label,
        keywords: library.keywords ?? [],
        width: library.width,
        height: library.height,
      });
      groups.set(library.groupId, group);
    });

    return [...groups.entries()].map(([id, group]) => ({
      id,
      title: group.title,
      items: group.items,
    }));
  }

  listToolbarTools() {
    return this.list().filter((contribution) => contribution.toolbar);
  }

  getToolbarGroups(): ToolToolbarGroup[] {
    const groups = new Map<string, { title: string; items: ToolToolbarItem[] }>();

    this.listToolbarTools().forEach((contribution) => {
      const { toolbar } = contribution;
      if (!toolbar) return;

      const group = groups.get(toolbar.groupId) ?? {
        title: toolbar.groupTitle ?? toolbar.groupId,
        items: [],
      };
      group.items.push({
        tool: contribution.id,
        icon: toolbar.icon,
        tip: toolbar.tip ?? contribution.label,
        shortcut: toolbar.shortcut,
        order: toolbar.order,
      });
      groups.set(toolbar.groupId, group);
    });

    return [...groups.entries()].map(([id, group]) => ({
      id,
      title: group.title,
      items: group.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    }));
  }
}
