import { readFile } from 'node:fs/promises';
import { dirname, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BuildOptions, Loader, Plugin } from 'esbuild';

const LOADERS: Readonly<Record<string, Loader>> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
};

/**
 * Bundling puts every file into one, so `import.meta.dirname` and friends would
 * all name the bundle's folder. Each of the package's own files has them replaced
 * with its real location before it is bundled, so paths built from them still work.
 */
export function preserveFileLocations(): Plugin {
  return {
    name: 'preserve-file-locations',
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        if (args.path.includes(`${sep}node_modules${sep}`)) return undefined;

        const dir = JSON.stringify(dirname(args.path));
        const file = JSON.stringify(args.path);
        const contents = (await readFile(args.path, 'utf8'))
          .replaceAll('import.meta.dirname', dir)
          .replaceAll('import.meta.filename', file)
          .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(args.path).href))
          .replace(/\b__dirname\b/g, dir)
          .replace(/\b__filename\b/g, file);

        return { contents, loader: LOADERS[extname(args.path)] ?? 'ts' };
      });
    },
  };
}

/**
 * Bundles TypeScript into one ESM file. Relative imports may be written with
 * `.js`, `.ts` or no extension, as in the rest of the codebase.
 */
export async function bundle(options: BuildOptions & { outfile: string }): Promise<void> {
  const { build } = await import('esbuild');
  await build({
    bundle: true,
    format: 'esm',
    sourcemap: 'inline',
    logLevel: 'warning',
    ...options,
    plugins: [preserveFileLocations(), ...(options.plugins ?? [])],
  });
}
