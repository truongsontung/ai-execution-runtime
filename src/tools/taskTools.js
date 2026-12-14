import { buildResult } from './execCommand.js';

/**
 * Task-management tools (§4): thin read/control views over the SAME Task
 * Manager registry used by exec_command/write_stdin — no separate database.
 */

export async function taskList(tm, args, ctx) {
  const items = tm.list({
    tenant: ctx.tenant,
    status: args.status,
    limit: args.limit ?? 50,
    ownerSessionId: ctx.controlIdentity ?? ctx.mcpSession,
    sessionFilter: args.session_filter ?? 'all',
  });
  return {
    isError: false,
    result: {
      count: items.length,
      running: tm.runningCount(ctx.tenant),
      current_session_id: ctx.mcpSession ?? null,
      tasks: items,
    },
  };
}

export async function taskGet(tm, args, ctx) {
  const task = tm.get(args.task_id, ctx.tenant);
  if (!task) {
    return {
      isError: true,
      result: {
        task_id: args.task_id,
        status: 'failed',
        error: {
          code: 'task_not_found',
          message: `Task ${args.task_id} does not exist or is not accessible in this tenant`,
        },
      },
    };
  }
  return { isError: false, result: tm.publicView(task) };
}

export async function taskOutput(tm, args, ctx) {
  const task = tm.get(args.task_id, ctx.tenant);
  if (!task) {
    return {
      isError: true,
      result: {
        task_id: args.task_id,
        status: 'failed',
        stdout: '',
        stderr: '',
        exit_code: null,
        duration_ms: 0,
        truncated: false,
        output_limit: null,
        error: {
          code: 'task_not_found',
          message: `Task ${args.task_id} does not exist or is not accessible in this tenant`,
        },
      },
    };
  }
  const cursor = task.output_cursors?.get(ctx.mcpSession) ?? { stdout: 0, stderr: 0 };
  const read = await tm.readNew(task, {
    stdoutOffset: args.stdout_offset ?? cursor.stdout,
    stderrOffset: args.stderr_offset ?? cursor.stderr,
    waitMs: args.wait_ms ?? 0,
  });
  if (args.stdout_offset === undefined || args.stderr_offset === undefined) {
    task.output_cursors?.set(ctx.mcpSession, {
      stdout: args.stdout_offset === undefined ? read.stdout_offset : cursor.stdout,
      stderr: args.stderr_offset === undefined ? read.stderr_offset : cursor.stderr,
    });
  }
  return {
    isError: false,
    result: {
      ...buildResult(task, { newOutput: read }),
      stdout_offset: read.stdout_offset,
      stderr_offset: read.stderr_offset,
      had_new_output: read.had_new_output,
    },
  };
}

export async function taskCancel(tm, args, ctx) {
  const task = tm.get(args.task_id, ctx.tenant);
  if (!task) {
    return {
      isError: true,
      result: {
        task_id: args.task_id,
        status: 'failed',
        error: {
          code: 'task_not_found',
          message: `Task ${args.task_id} does not exist or is not accessible from this session`,
        },
      },
    };
  }
  if (args.expected_version !== undefined && args.expected_version !== task.version) {
    return {
      isError: true,
      result: {
        task_id: task.task_id,
        status: task.status,
        version: task.version,
        error: { code: 'version_conflict', message: 'Task changed since it was inspected. Refresh task details before retrying.' },
      },
    };
  }
  if (task.status !== 'running' && task.status !== 'queued') {
    return {
      isError: false,
      result: {
        ...tm.publicView(task),
        message: `Task already ended with status "${task.status}"`,
      },
    };
  }
  const controlIdentity = ctx.controlIdentity ?? ctx.mcpSession;
  if (task.owner_session_id !== controlIdentity) {
    return {
      isError: true,
      result: {
        task_id: task.task_id,
        status: task.status,
        error: {
          code: 'owner_control_required',
          message: 'This task belongs to a different authenticated task owner. Read access is allowed, but control requires the owner identity.',
        },
        owner_session_id: task.owner_session_id,
        control_allowed: false,
      },
    };
  }
  await tm.cancel(task, { reason: 'cancelled_via_task_cancel', actorSession: controlIdentity });
  const cursor = task.read_cursors?.get(ctx.mcpSession) ?? { stdout: 0, stderr: 0 };
  const read = await tm.readNew(task, {
    stdoutOffset: cursor.stdout,
    stderrOffset: cursor.stderr,
  });
  task.read_cursors?.set(ctx.mcpSession, { stdout: read.stdout_offset, stderr: read.stderr_offset });
  return {
    isError: false,
    result: {
      ...buildResult(task, { newOutput: read }),
      message: 'Terminate signal sent to process',
    },
  };
}
