import { config } from '../config.js';
import { buildResult } from './execCommand.js';

function fail(code, message, task) {
  return {
    isError: true,
    result: {
      task_id: task?.task_id ?? null,
      session_id: task?.task_id ?? null,
      status: 'failed',
      stdout: '',
      stderr: '',
      exit_code: null,
      duration_ms: 0,
      truncated: false,
      output_limit: task?.output_limit ?? null,
      error: { code, message },
    },
  };
}

/**
 * write_stdin — continue an existing session (§9-B): write stdin, resize PTY,
 * terminate, or poll for NEW output since the previous read. Never creates a
 * new process; never repeats old output.
 */
export async function writeStdin(tm, args, ctx) {
  const task = tm.get(args.task_id, ctx.tenant);
  if (!task) {
    return fail(
      'task_not_found',
      `Task ${args.task_id} does not exist or is not accessible in this tenant`,
      null
    );
  }

  const action = args.action || (args.data !== undefined && args.data !== '' ? 'write' : 'poll');
  const waitMs = args.wait_ms ?? 1000;
  const controlIdentity = ctx.controlIdentity ?? ctx.mcpSession;
  const isOwner = !!task.owner_session_id && task.owner_session_id === controlIdentity;

  // Polling is shared/read-only. Process control is restricted to the stable
  // authenticated principal (or tenant identity when no principal is issued).
  if (['write', 'resize', 'terminate'].includes(action) && !isOwner) {
    return {
      isError: true,
      result: {
        task_id: task.task_id,
        status: task.status,
        stdout: '',
        stderr: '',
        exit_code: task.exit_code,
        error: {
          code: 'owner_control_required',
          message: 'This task belongs to a different authenticated task owner. You may poll output, but stdin, resize and terminate are owner-only.',
        },
        owner_session_id: task.owner_session_id,
        control_allowed: false,
      },
    };
  }
  if (['write', 'resize', 'terminate'].includes(action) && args.expected_version !== undefined && args.expected_version !== task.version) {
    return fail('version_conflict', 'Task changed since it was inspected. Refresh task details before retrying.', task);
  }

  const cursor = task.read_cursors?.get(ctx.mcpSession) ?? { stdout: 0, stderr: 0 };

  if (action === 'terminate') {
    if (task.status !== 'running' && task.status !== 'queued') {
      const read = await tm.readNew(task, {
        stdoutOffset: cursor.stdout,
        stderrOffset: cursor.stderr,
      });
      task.read_cursors?.set(ctx.mcpSession, { stdout: read.stdout_offset, stderr: read.stderr_offset });
      return { isError: false, result: buildResult(task, { newOutput: read }) };
    }
    await tm.cancel(task, { reason: 'cancelled_via_write_stdin', actorSession: controlIdentity });
    const read = await tm.readNew(task, {
      stdoutOffset: cursor.stdout,
      stderrOffset: cursor.stderr,
    });
    task.read_cursors?.set(ctx.mcpSession, { stdout: read.stdout_offset, stderr: read.stderr_offset });
    return { isError: false, result: buildResult(task, { newOutput: read }) };
  }

  if (task.status !== 'running') {
    // Ended task: still deliver any unread output, report final state.
    const read = await tm.readNew(task, {
      stdoutOffset: cursor.stdout,
      stderrOffset: cursor.stderr,
    });
    task.read_cursors?.set(ctx.mcpSession, { stdout: read.stdout_offset, stderr: read.stderr_offset });
    if (action === 'write') {
      return {
        isError: true,
        result: {
          ...buildResult(task, { newOutput: read }),
          error: {
            code: 'task_not_running',
            message: `Task ended with status "${task.status}" (exit_code=${task.exit_code}); stdin write is not possible`,
          },
        },
      };
    }
    return { isError: false, result: buildResult(task, { newOutput: read }) };
  }

  if (action === 'resize') {
    if (!task.tty) {
      return fail('not_a_tty', 'Task was not started with tty=true; PTY resize is not possible', task);
    }
    if (!Number.isInteger(args.cols) || !Number.isInteger(args.rows)) {
      return fail('invalid_arguments', 'resize requires integer cols and rows', task);
    }
    task.last_modified_by = ctx.mcpSession;
    task.updated_at = new Date().toISOString();
    task.version = (task.version ?? 0) + 1;
    try {
      await tm.client.request('command/exec/resize', {
        processId: task.task_id,
        size: { cols: args.cols, rows: args.rows },
      });
    } catch (err) {
      return fail('resize_failed', String(err.message ?? err), task);
    }
    const read = await tm.readNew(task, {
      stdoutOffset: task.read_cursors?.get(ctx.mcpSession)?.stdout ?? 0,
      stderrOffset: task.read_cursors?.get(ctx.mcpSession)?.stderr ?? 0,
      waitMs: Math.min(waitMs, 1000),
    });
    task.read_cursors?.set(ctx.mcpSession, { stdout: read.stdout_offset, stderr: read.stderr_offset });
    return { isError: false, result: buildResult(task, { newOutput: read }) };
  }

  if (action === 'write') {
    if (!task.stdinEnabled) {
      return fail(
        'stdin_not_enabled',
        'Process was started without stdin streaming; re-run exec_command with stdin=true (or tty=true) to enable write_stdin',
        task
      );
    }
    if (args.data === undefined || args.data === null) {
      return fail('invalid_arguments', 'action="write" requires the data parameter', task);
    }
    task.last_modified_by = ctx.mcpSession;
    task.updated_at = new Date().toISOString();
    task.version = (task.version ?? 0) + 1;
    try {
      await tm.client.request('command/exec/write', {
        processId: task.task_id,
        deltaBase64: Buffer.from(String(args.data), 'utf8').toString('base64'),
        closeStdin: !!args.close_stdin,
      });
    } catch (err) {
      return fail('write_failed', String(err.message ?? err), task);
    }
  }

  const read = await tm.readNew(task, {
    stdoutOffset: cursor.stdout,
    stderrOffset: cursor.stderr,
    waitMs,
  });
  task.read_cursors?.set(ctx.mcpSession, { stdout: read.stdout_offset, stderr: read.stderr_offset });

  const result = buildResult(task, { newOutput: read });
  if (task.status === 'running') result.status = 'running';
  return { isError: false, result };
}
