import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const files = ['styles.css', 'snapshot.js', 'app.js', 'hosted.js', 'assets/observatory.jpg'];
await mkdir('public/assets', { recursive: true });
const html = await readFile('index.html', 'utf8');
await writeFile('public/index.html', html.replace('  <script defer src="app.js">', '  <script defer src="hosted.js"></script>\n  <script defer src="app.js">'));
await Promise.all(files.map(file => copyFile(file, 'public/' + file)));
