const WSL_CONTEXT_PREFIX = "wsl:";
const WSL_DISTRO_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const WINDOWS_DRIVE_PATH_PATTERN = /^([A-Za-z]):[\\/](.*)$/;

/**
 * Parses a Docker context string for a `wsl:<distro>` target.
 * Returns the validated distro name, or `null` for standard Docker contexts.
 */
export function parseWslDockerContext(dockerContext) {
  if (typeof dockerContext !== "string" || !dockerContext.startsWith(WSL_CONTEXT_PREFIX)) {
    return null;
  }
  const distro = dockerContext.slice(WSL_CONTEXT_PREFIX.length);
  if (!WSL_DISTRO_NAME_PATTERN.test(distro)) {
    throw new Error(`Invalid WSL docker context distro name: ${dockerContext}`);
  }
  return distro;
}

/**
 * Converts a Windows drive path (`C:\foo\bar` or `D:/a/b`) to a WSL mount path
 * (`/mnt/c/foo/bar`). Leaves POSIX paths and non-drive paths untouched.
 */
export function toWslMountPath(windowsPath) {
  if (typeof windowsPath !== "string") return windowsPath;
  const match = WINDOWS_DRIVE_PATH_PATTERN.exec(windowsPath);
  if (!match) return windowsPath;
  const drive = match[1].toLowerCase();
  const rest = match[2].replace(/[\\/]+/g, "/").replace(/^\/+/, "");
  return rest ? `/mnt/${drive}/${rest}` : `/mnt/${drive}`;
}

/**
 * Builds the `execFile` command, argument array, and options for invoking Docker
 * either directly via `--context` or inside a dedicated WSL 2 distro.
 */
export function buildDockerExecInvocation({ dockerPath, dockerContext, args = [] } = {}) {
  const rawArgs = Array.isArray(args) ? args.map((item) => String(item)) : [];
  const distro = parseWslDockerContext(dockerContext);
  if (distro) {
    const mappedArgs = rawArgs[0] === "cp"
      ? rawArgs.map((arg, index) => (index > 0 && WINDOWS_DRIVE_PATH_PATTERN.test(arg) ? toWslMountPath(arg) : arg))
      : rawArgs;
    return {
      command: dockerPath || "wsl.exe",
      args: ["-d", distro, "-u", "root", "--", "docker", ...mappedArgs],
      options: {
        windowsHide: true,
        env: { ...process.env, WSL_UTF8: "1" }
      }
    };
  }
  return {
    command: dockerPath,
    args: ["--context", dockerContext, ...rawArgs],
    options: {}
  };
}
