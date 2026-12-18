/**
 * Writes the CHANGELOG.md that ships in the .eext from the repository's CHANGELOG.md.
 *
 * The extension marketplace needs a CHANGELOG.md in the package, and its upload check warns about
 * anything that looks like private contact details. The repository's changelog is the whole
 * development history (names of the people who reported a problem, their home folders), so the
 * package gets the newest entries only, with those details taken out.
 */
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';

const KEEP = 10;

export function packageChangelog(source: string, keep = KEEP): string {
	const parts = source.split(/^(?=## \[)/m);
	const entries = parts.slice(1, keep + 1).map((e) => e.trimEnd());
	const body = entries.join('\n\n')
		// Home folders: /Users/<name>/..., /home/<name>/..., C:\Users\<name>\...
		.replace(/\/(Users|home)\/[^/\s`'"]+/g, '~')
		.replace(/[A-Z]:\\Users\\[^\\\s`'"]+/g, '~')
		// Anything shaped like an address, and npm scopes, which an address check can take for one.
		.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '(address removed)')
		.replace(/`@([\w-]+)\//g, '`$1/')
		// Who reported it is not part of what changed.
		.replace(/\b([Ff])rom Balazs\b/g, '$1rom a report')
		.replace(/\bBalazs\b/g, 'the user');
	return `# Changelog\n\nThe newest ${entries.length} versions. The full history is in the repository: https://github.com/rbhun/easyeda-return-path/blob/main/CHANGELOG.md\n\n${body}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const dir = path.dirname(fileURLToPath(import.meta.url));
	const source = fs.readFileSync(path.join(dir, '../../../CHANGELOG.md'), 'utf8');
	fs.writeFileSync(path.join(dir, '../CHANGELOG.md'), packageChangelog(source));
}
