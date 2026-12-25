import type { CommandContribution, CommandResult } from "../api/command";
import type Editor from "../editor";

type CommandMatch<TPayload = unknown> = {
  command: CommandContribution<TPayload>;
  payload?: TPayload;
};

export interface BatchCommandEntry<TPayload = unknown> {
  id: string;
  payload?: TPayload;
}

export interface BatchResultEntry extends BatchCommandEntry, CommandResult {
  /** Present when an atomic batch failed and this entry's changes were rolled back. */
  reverted?: boolean;
}

export interface BatchCommandResult extends CommandResult {
  results: BatchResultEntry[];
  rolledBack?: boolean;
  rollbackFailed?: boolean;
}

function describeBatchError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return "未知错误";
}

export interface BatchCommandOptions {
  /** Wrap the whole batch in one history transaction (default: true). */
  atomic?: boolean;
  /** Stop at the first failing command (default: true). */
  stopOnError?: boolean;
}

export class CommandRegistry {
  private editor: Editor;
  private contributions = new Map<string, CommandContribution>();

  constructor(editor: Editor) {
    this.editor = editor;
  }

  register<TPayload = unknown>(
    command: CommandContribution<TPayload>,
  ): CommandContribution<TPayload> {
    const existing = this.contributions.get(command.id) as
      | CommandContribution<TPayload>
      | undefined;
    if (existing) {
      console.warn(
        `Command id already registered: ${command.id} ` +
        `(existing plugin: ${existing.pluginId ?? "unknown"}, ignored plugin: ${command.pluginId ?? "unknown"})`,
      );
      return existing;
    }

    this.contributions.set(command.id, command as CommandContribution);
    return command;
  }

  unregister(id: string): void {
    this.contributions.delete(id);
  }

  unregisterByPlugin(pluginId: string): void {
    this.contributions.forEach((command, id) => {
      if (command.pluginId === pluginId) {
        this.contributions.delete(id);
      }
    });
  }

  async execute<TPayload = unknown>(id: string, payload?: TPayload): Promise<CommandResult> {
    const matched = this.resolve(id, payload);
    if (!matched) {
      return { success: false, message: `未知操作: ${id}` };
    }

    const result = await matched.command.run(this.editor, matched.payload);
    return {
      ...result,
      warning: result.warning ?? matched.command.warning,
      refreshZoom: result.refreshZoom ?? matched.command.refreshZoom,
    };
  }

  /**
   * Execute a sequence of commands as one batch. Atomic batches commit as a
   * single history entry and roll back to the pre-batch snapshot on failure.
   * Command failures are reported in the result; an outer transaction remains
   * owned by its caller and is never rolled back here.
   */
  async executeBatch(
    entries: BatchCommandEntry[],
    options: BatchCommandOptions = {},
  ): Promise<BatchCommandResult> {
    if (!entries.length) {
      return { success: true, message: "没有需要执行的命令", results: [] };
    }

    const atomic = options.atomic ?? true;
    const stopOnError = options.stopOnError ?? true;
    const transactional = atomic && entries.length > 1;
    const ownsTransaction = transactional && !this.editor.isInTransaction;
    const results: BatchResultEntry[] = [];
    let warning: boolean | undefined;
    let refreshZoom = false;
    let failureCount = 0;

    if (ownsTransaction) this.editor.beginTransaction();
    try {
      for (const entry of entries) {
        let result: CommandResult;
        try {
          // Sequential execution is required: later commands may read earlier results.
          // eslint-disable-next-line no-await-in-loop
          result = await this.execute(entry.id, entry.payload);
        } catch (error) {
          result = { success: false, message: describeBatchError(error) };
        }
        results.push({ id: entry.id, payload: entry.payload, ...result });
        if (result.warning) warning = result.warning;
        if (result.refreshZoom) refreshZoom = true;
        if (!result.success) {
          failureCount++;
          if (stopOnError) break;
        }
      }

      if (failureCount && transactional) {
        const details = results
          .map((item, index) => (!item.success ? `第 ${index + 1} 项(${item.id}): ${item.message}` : null))
          .filter(Boolean)
          .join("；");
        if (ownsTransaction) {
          let rolledBack = false;
          let rollbackError: unknown;
          try {
            rolledBack = this.editor.rollbackTransaction?.() ?? false;
          } catch (error) {
            rollbackError = error;
          }
          if (rolledBack) {
            results.forEach((item) => { item.reverted = true; });
            return {
              success: false,
              message: `批处理失败，已回滚：${details}`,
              warning,
              refreshZoom,
              results,
              rolledBack: true,
            };
          }
          console.error("批处理回滚失败", rollbackError);
          return {
            success: false,
            message: `批处理失败且回滚失败，画布可能保留部分修改：${details}`,
            warning: true,
            refreshZoom,
            results,
            rolledBack: false,
            rollbackFailed: true,
          };
        }
        return {
          success: false,
          message: `批处理失败，已由外层事务接管回滚：${details}`,
          warning: true,
          refreshZoom,
          results,
          rolledBack: false,
        };
      }

      if (ownsTransaction) this.editor.endTransaction();
      return {
        success: failureCount === 0,
        message: failureCount
          ? `批处理部分完成：${failureCount} 项失败`
          : results.length === 1 ? results[0].message : `已执行 ${results.length} 项批处理操作`,
        warning,
        refreshZoom,
        results,
      };
    } catch (error) {
      let rolledBack = false;
      let rollbackError: unknown;
      if (ownsTransaction) {
        try {
          rolledBack = this.editor.rollbackTransaction?.() ?? false;
        } catch (nestedError) {
          rollbackError = nestedError;
        }
      }
      if (rollbackError) console.error("批处理回滚失败", rollbackError);
      return {
        success: false,
        message: rolledBack
          ? `批处理异常，已回滚：${describeBatchError(error)}`
          : `批处理异常，画布可能保留部分修改：${describeBatchError(error)}`,
        warning: true,
        refreshZoom,
        results,
        rolledBack,
        rollbackFailed: Boolean(rollbackError),
      };
    }
  }

  has(id: string): boolean {
    return Boolean(this.resolve(id));
  }

  get(id: string): CommandContribution | undefined {
    return this.resolve(id)?.command;
  }

  list(): CommandContribution[] {
    return [...this.contributions.values()];
  }

  listByPlugin(pluginId: string): CommandContribution[] {
    return this.list().filter((command) => command.pluginId === pluginId);
  }

  private resolve<TPayload = unknown>(
    id: string,
    payload?: TPayload,
  ): CommandMatch<TPayload> | null {
    const exact = this.contributions.get(id) as CommandContribution<TPayload> | undefined;
    if (exact) return { command: exact, payload };

    for (const command of this.contributions.values()) {
      const matchedPayload = command.match?.(id);
      if (matchedPayload != null) {
        return {
          command: command as CommandContribution<TPayload>,
          payload: matchedPayload as TPayload,
        };
      }
    }

    return null;
  }
}
