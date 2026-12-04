// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { glob } from 'glob';
import yaml from 'js-yaml';
import Papa from 'papaparse';
import { getConfig } from './env-config.js';
import { PUBLIC_REPO_DIR, rewriteHtmlImageLinks } from './html-image-links.mjs';
import { parseReleaseFeed, readReleaseDates } from './release-feed.mjs';
import {
  normalizePathSeparators,
  normalizePathToKebabCase,
  normalizeSuffixForDirectoryStyleURL,
} from './utils.js';

const FRONT_MATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * Parses YAML front matter from markdown content. Drop-in for the gray-matter
 * subset used here, backed by js-yaml v4 (which exposes `load`/`dump`, not the
 * removed `safeLoad`/`safeDump`).
 * @param {string} content - Markdown content, optionally prefixed with front matter
 * @returns {{ data: Record<string, any>, content: string }} Parsed front matter and the body
 */
function matter(content) {
  const match = FRONT_MATTER_RE.exec(content);
  if (!match) return { data: {}, content };
  const data = yaml.load(match[1]) ?? {};
  return { data: typeof data === 'object' ? data : {}, content: content.slice(match[0].length) };
}

/**
 * Serializes a front matter object onto markdown content, replacing any existing
 * front matter. Mirrors `gray-matter`'s `stringify` output for our usage.
 * @param {string} content - Markdown content, optionally prefixed with front matter
 * @param {Record<string, any>} data - Front matter object to serialize
 * @returns {string} Markdown content with the serialized front matter prepended
 */
matter.stringify = function stringifyFrontmatter(content, data) {
  const body = matter(content).content;
  const frontMatter = yaml.dump(data, { lineWidth: -1 }).trimEnd();
  return `---\n${frontMatter}\n---\n${body.endsWith('\n') ? body : `${body}\n`}`;
};

// CONFIGURATION
const APP_LOCATION = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ASSETS_DEST_PATH = path.join(APP_LOCATION, 'src/assets');
const CONTENT_DEST_PATH = path.join(APP_LOCATION, 'src/content/docs');
// Served verbatim, so an AI assistant can be handed the URL of a plain-text guide.
const PUBLIC_DOCS_DEST_PATH = path.join(APP_LOCATION, 'public/docs');
const PUBLIC_REPO_DEST_PATH = path.join(APP_LOCATION, 'public', PUBLIC_REPO_DIR);
const MONOREPO_ROOT = path.resolve(APP_LOCATION, '../..');
const CHANGELOG_PATH = path.join(MONOREPO_ROOT, 'apps/owox/CHANGELOG.md');

/**
 * Main sync function that orchestrates the entire process
 */
async function syncDocs() {
  console.log('Starting documentation sync...');

  // 1. Clear previos results and setup directories
  prepareFileSystem();

  // 2. Find all markdown files
  await processMarkdownFiles();

  // 4. Process manifests for Connectors
  await processManifests();

  // 5. Publish the plain-text guides for AI assistants
  await publishLlmsGuides();

  // 6. Publish the release feed that app versions 0.46 and earlier read to announce a release
  publishReleaseFeed();

  console.log(`Documentation sync completed successfully!`);
}

/**
 * Cleans and creates necessary directories for content and assets
 */
function prepareFileSystem() {
  fs.rmSync(CONTENT_DEST_PATH, { recursive: true, force: true });
  fs.rmSync(ASSETS_DEST_PATH, { recursive: true, force: true });
  fs.rmSync(PUBLIC_DOCS_DEST_PATH, { recursive: true, force: true });
  fs.rmSync(PUBLIC_REPO_DEST_PATH, { recursive: true, force: true });
  fs.mkdirSync(CONTENT_DEST_PATH, { recursive: true });
  fs.mkdirSync(ASSETS_DEST_PATH, { recursive: true });
}

/**
 * Copies every `docs/**\/*.llms.txt` to the same path under `public/`, so the site serves it
 * as-is (e.g. /docs/connectors/manifest-reference.llms.txt) and no sidebar entry is created.
 */
async function publishLlmsGuides() {
  const guides = await glob('docs/**/*.llms.txt', { cwd: MONOREPO_ROOT });
  for (const relativePath of guides) {
    const destinationPath = path.join(APP_LOCATION, 'public', relativePath);
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    fs.copyFileSync(path.join(MONOREPO_ROOT, relativePath), destinationPath);
  }
  console.log(`Published ${guides.length} AI assistant guide(s).`);
}

/**
 * Writes /docs/releases.json: the recent releases with their dates, changes and what's-new
 * videos, which app versions 0.46 and earlier announce to signed-in users once per release.
 * Later versions read the feed owox.com publishes with its changelog page.
 */
function publishReleaseFeed() {
  const feed = fs.existsSync(CHANGELOG_PATH)
    ? parseReleaseFeed(fs.readFileSync(CHANGELOG_PATH, 'utf8'), {
        releaseDates: readReleaseDates(MONOREPO_ROOT, CHANGELOG_PATH),
      })
    : { releases: [] };
  fs.mkdirSync(PUBLIC_DOCS_DEST_PATH, { recursive: true });
  fs.writeFileSync(path.join(PUBLIC_DOCS_DEST_PATH, 'releases.json'), JSON.stringify(feed));
  console.log(`Published the release feed with ${feed.releases.length} release(s).`);
}

/**
 * Processes all necessary markdown files
 */
async function processMarkdownFiles() {
  const sourceFiles = await findMarkdownFiles();

  if (sourceFiles.length === 0) {
    console.log('No .md files found.');
    return;
  }

  const metaData = prepareMetadataContent();

  console.log(`Processing ${sourceFiles.length} .md files...`);

  // Process each file
  for (const sourceFilePath of sourceFiles) {
    console.log(`Processing: ${path.relative(MONOREPO_ROOT, sourceFilePath)}`);

    // 1. Prepare file paths and read the content
    const filePaths = defineFilePaths(sourceFilePath);
    fs.mkdirSync(path.dirname(filePaths.destinationPath), { recursive: true });

    let fileContent = fs.readFileSync(filePaths.sourcePath, 'utf-8');

    // 2. Find, copy, and replace image paths
    fileContent = processImageLinks(fileContent, filePaths);

    // 2b. Copy files referenced by HTML <img>/<source> tags and point the tags at public/
    fileContent = processHtmlImageLinks(fileContent, filePaths);

    // 3. Find and replace paths to other file links
    fileContent = processDocumentLinks(fileContent, filePaths);

    // 4. Replace bare GitHub video links on HTML tag
    fileContent = processGithubVideoLinks(fileContent);

    // 5. Frontmatter
    fileContent = processFrontmatter(fileContent, filePaths, metaData);

    fs.writeFileSync(filePaths.destinationPath, fileContent);
  }
}

/**
 * Processes all necessary manifest files to create _meta.yml files for customization groups in sidebar.
 */
async function processManifests() {
  const manifestFiles = await findManifestFiles();

  if (manifestFiles.length === 0) {
    console.log('No manifest.json files found.');
    return;
  }

  console.log(`Processing ${manifestFiles.length} manifest.json files...`);

  for (const manifestPath of manifestFiles) {
    const relativeManifestPath = path.relative(MONOREPO_ROOT, manifestPath);
    console.log(`Processing: ${relativeManifestPath}`);

    const manifestContent = fs.readFileSync(manifestPath, 'utf-8');
    const manifestData = JSON.parse(manifestContent);

    if (!manifestData.title) {
      console.warn(`Skipping manifest, no 'title' field found in: ${relativeManifestPath}`);
      continue;
    }

    // Prepare content
    const metaDataObject = { label: manifestData.title, collapsed: true };
    const fileContent = yaml.dump(metaDataObject);

    // Define the destination directory
    const destinationDir = defineFilePaths(path.dirname(manifestPath)).destinationPath;

    // Create the directory if it doesn't exist and write the file.
    fs.mkdirSync(destinationDir, { recursive: true });

    fs.writeFileSync(path.join(destinationDir, '_meta.yml'), fileContent);
  }
}

/**
 * Finds all markdown files in the monorepo based on search patterns
 * @returns {Promise<string[]>} - Array of absolute paths to markdown files
 */
async function findMarkdownFiles() {
  const searchPatterns = [
    '*.md',
    'apps/**/*.md',
    'docs/**/*.md',
    'packages/**/*.md',
    'licenses/**/*.md',
  ];

  const ignorePatterns = [
    '**/node_modules/**',
    '**/CHANGELOG.md',
    'apps/docs/src/**',
    'apps/web/src/**',
    // Internal specs/plans (gitignored) and dev-tooling READMEs are NOT product
    // docs; excluding them keeps their repo-relative file links (e.g. to sibling
    // .sql/.json) from being rewritten into broken site links by the link check.
    'docs/superpowers/**',
    '**/scripts/**',
  ];

  const sourceFiles = await glob(searchPatterns, {
    cwd: MONOREPO_ROOT,
    ignore: ignorePatterns,
    absolute: true,
  });

  // Manualy add main Changelog
  if (!sourceFiles.includes(CHANGELOG_PATH) && fs.existsSync(CHANGELOG_PATH)) {
    sourceFiles.push(CHANGELOG_PATH);
  }

  return sourceFiles;
}

/**
 * Finds all manifest.json files in the connectors directories.
 * @returns {Promise<string[]>} - Array of absolute paths to manifest files.
 */
async function findManifestFiles() {
  const searchPatterns = ['packages/connectors/**/manifest.json'];
  const ignorePatterns = ['**/node_modules/**'];

  const manifestFiles = await glob(searchPatterns, {
    cwd: MONOREPO_ROOT,
    ignore: ignorePatterns,
    absolute: true,
  });

  return manifestFiles;
}

/**
 * Defines and normalizes file paths for processing
 * @param {string} sourcePath - Absolute path to source file
 * @returns {Object} - Object containing sourcePath, relativePath, and destinationPath
 */
function defineFilePaths(sourcePath) {
  // Get a relative path to preserve the structure
  const relativePath = path.relative(MONOREPO_ROOT, sourcePath);

  const normalizedRelativePath = normalizePathToKebabCase(relativePath);

  const destinationPath =
    sourcePath === CHANGELOG_PATH
      ? path.join(CONTENT_DEST_PATH, 'docs/changelog.md')
      : path.join(
          CONTENT_DEST_PATH,
          normalizedRelativePath === 'readme.md' ? 'index.md' : normalizedRelativePath
        );

  return {
    sourcePath,
    relativePath,
    destinationPath,
  };
}

/**
 * Processes image links in markdown content, copying images and updating paths
 * @param {string} fileContent - Markdown content
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 * @returns {string} - Updated markdown content with processed image links
 */
function processImageLinks(fileContent, filePaths) {
  const imageRegex = /!\[(.*?)\]\((?!https?:\/\/)(.*?)\)/g;

  let match;
  while ((match = imageRegex.exec(fileContent)) !== null) {
    const [fullMatch, altText, originalImagePath] = match;

    // Find an absolute path for original image
    const sourceImageAbsPath = path.resolve(path.dirname(filePaths.sourcePath), originalImagePath);
    if (fs.existsSync(sourceImageAbsPath)) {
      // Create a new path for the image while preserving the structure
      const relativeImagePath = path.relative(MONOREPO_ROOT, sourceImageAbsPath);
      const normalizedImagePath = normalizePathToKebabCase(relativeImagePath);
      const destImageAbsPath = path.join(ASSETS_DEST_PATH, normalizedImagePath);
      const destImageUrl = normalizePathSeparators(
        path.relative(filePaths.destinationPath, destImageAbsPath).substring(3) // delete first '../'
      );

      // Copy image
      fs.mkdirSync(path.dirname(destImageAbsPath), { recursive: true });
      fs.copyFileSync(sourceImageAbsPath, destImageAbsPath);

      // Replace a relative path on absolute
      fileContent = fileContent.replace(fullMatch, `![${altText}](${destImageUrl})`);
    }
  }

  return fileContent;
}

/**
 * Rewrites relative HTML image references (`<img src>`, `<img|source srcset>`) to URLs served
 * from `public/`, copying each referenced repo file there
 * @param {string} fileContent - Markdown content
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 * @returns {string} - Updated markdown content with processed HTML image references
 */
function processHtmlImageLinks(fileContent, filePaths) {
  const { content, copies } = rewriteHtmlImageLinks(fileContent, {
    sourceDir: path.dirname(filePaths.sourcePath),
    monorepoRoot: MONOREPO_ROOT,
    base: getConfig().base,
    fileExists: absPath => fs.existsSync(absPath) && fs.statSync(absPath).isFile(),
  });

  for (const { from, publicPath } of copies) {
    const destination = path.join(APP_LOCATION, 'public', publicPath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(from, destination);
  }

  return content;
}

/**
 * Processes document links in markdown content, normalizing and updating paths
 * @param {string} fileContent - Markdown content
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 * @returns {string} - Updated markdown content with processed document links
 */
function processDocumentLinks(fileContent, filePaths) {
  const baseURL = getConfig().base;
  const rootContentIndexFile = path.join(CONTENT_DEST_PATH, 'index.md');

  // A target with a URL scheme (`https:`, `mailto:`, the `dm:` of a Data Mart reference in a SQL
  // example) is not a path to another document.
  const linkRegex = /(?<!!)\[([^\]]*?)\]\((?![a-zA-Z][a-zA-Z0-9+.-]*:)([^)]*?)\)/g;

  return fileContent.replace(linkRegex, (fullMatch, linkText, originalLinkPath) => {
    let normalizedLinkPath;
    if (filePaths.destinationPath === rootContentIndexFile && linkText === 'Source Code') {
      normalizedLinkPath = 'https://github.com/OWOX/owox-data-marts/tree/main/' + originalLinkPath;
    } else if (originalLinkPath.startsWith('#')) {
      normalizedLinkPath = originalLinkPath;
    } else {
      const absoluteLinkPath = path.join(path.dirname(filePaths.sourcePath), originalLinkPath);
      const relativeLinkPath = path.relative(MONOREPO_ROOT, absoluteLinkPath);
      const normalizedRelativePath = normalizePathToKebabCase(relativeLinkPath);
      const destLinkAbsPath = path.join(CONTENT_DEST_PATH, normalizedRelativePath);
      let destLinkUrl = normalizePathSeparators(path.relative(CONTENT_DEST_PATH, destLinkAbsPath));
      destLinkUrl = destLinkUrl === 'readme.md' ? '' : destLinkUrl;
      destLinkUrl = baseURL + '/' + destLinkUrl.replace(/\.md/, '');

      normalizedLinkPath = normalizeSuffixForDirectoryStyleURL(destLinkUrl)
        .replace('//', '/')
        .replace('/readme/#', '/#');
    }
    return `[${linkText}](${normalizedLinkPath})`;
  });
}

/**
 * GitHub attachment videos that also exist on Cloudflare Stream.
 * The GitHub URL stays in the source markdown so github.com renders an inline player;
 * the site build swaps it for the Cloudflare player. paddingTop preserves each video's aspect ratio.
 */
const GITHUB_TO_CLOUDFLARE_VIDEOS = {
  'd2d9d913-a6fc-4949-a8e8-d697abd1631a': {
    cloudflareId: '4cb8184b0d34d9a293de77e73e405d55',
    paddingTop: '72.19%',
  },
  '95e499eb-0a36-4180-846b-a829294e1afe': {
    cloudflareId: '93985b60a2758efc77b762f9e291870e',
    paddingTop: '69.95%',
  },
  'dcb60ce1-dd7b-4783-b19c-f2fd85079e1f': {
    cloudflareId: 'e5dc9849e472884ef88fb5e98e7acc99',
    paddingTop: '59.11%',
  },
};

/**
 * Renders a Cloudflare Stream iframe embed
 * @param {string} url - Cloudflare Stream iframe URL
 * @param {string} paddingTop - Aspect-ratio padding for the responsive wrapper
 * @returns {string} - HTML embed block
 */
function renderCloudflareEmbed(url, paddingTop) {
  return `<!-- markdownlint-disable-next-line MD033 MD034 -->
<div style="position: relative; padding-top: ${paddingTop};">
  <iframe
    src="${url}"
    loading="lazy"
    style="border: none; position: absolute; top: 0; left: 0; height: 100%; width: 100%;"
    allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture;"
    allowfullscreen="true"
  ></iframe>
</div>`;
}

/**
 * Indents every line of a replacement block like the line it replaces, so a video inside a
 * list item (for example a changelog entry) stays in that item instead of ending the list
 * @param {string} line - Original Markdown line
 * @param {string} block - Replacement block
 * @returns {string} - Replacement block with the original line's indentation
 */
function indentLikeLine(line, block) {
  const indent = line.match(/^\s*/)[0];
  return block
    .split('\n')
    .map(blockLine => indent + blockLine)
    .join('\n');
}

/**
 * Processes GitHub video links in markdown content, converting bare URLs to HTML video tags
 * @param {string} fileContent - Markdown content
 * @returns {string} - Updated markdown content with GitHub video URLs converted to HTML video elements
 */
function processGithubVideoLinks(fileContent) {
  const lines = fileContent.split('\n');

  const processedLines = lines.map(line => {
    // Remove markdownlint comments before checking the URL
    const trimmedLine = line
      .trim()
      .replace(/<!--.*?-->/g, '')
      .trim();
    if (
      trimmedLine.startsWith('<https://github.com/user-attachments/assets/') ||
      trimmedLine.startsWith('https://github.com/user-attachments/assets/')
    ) {
      // Extract clean URL by removing angle brackets if present
      const cleanUrl = trimmedLine.replace(/^<|>$/g, '');
      const assetId = cleanUrl.split('/assets/')[1];
      const cloudflareVideo = GITHUB_TO_CLOUDFLARE_VIDEOS[assetId];
      if (cloudflareVideo) {
        return indentLikeLine(
          line,
          renderCloudflareEmbed(
            `https://customer-4geatlj66rtkaxtz.cloudflarestream.com/${cloudflareVideo.cloudflareId}/iframe`,
            cloudflareVideo.paddingTop
          )
        );
      }
      return indentLikeLine(
        line,
        `<!-- markdownlint-disable-next-line MD033 MD034 -->
<video controls playsinline muted style="max-width: 100%; height: auto;">
  <!-- markdownlint-disable-next-line MD033 MD034 -->
  <source src="${cleanUrl}" type="video/mp4">
  Your browser does not support the video tag.
</video>`
      );
    }
    // Cloudflare Stream URLs are not supported by markdownlint, so we need to return the original line.
    if (
      trimmedLine.startsWith('<https://customer-4geatlj66rtkaxtz.cloudflarestream.com/') ||
      trimmedLine.startsWith('https://customer-4geatlj66rtkaxtz.cloudflarestream.com/')
    ) {
      // Extract clean URL by removing angle brackets if present
      const cleanUrl = trimmedLine.replace(/^<|>$/g, '');
      return indentLikeLine(line, renderCloudflareEmbed(cleanUrl, '56.25%'));
    }
    return line;
  });

  // An HTML block runs to the next blank line, so content right after an embed must be separated
  return processedLines
    .map((processedLine, index) => {
      const isEmbed = processedLine !== lines[index];
      const nextLine = lines[index + 1] ?? '';
      return isEmbed && nextLine.trim() !== '' ? `${processedLine}\n` : processedLine;
    })
    .join('\n');
}

/**
 * Processes frontmatter metadata by orchestrating title, sidebar, and meta info processing
 * @param {string} fileContent - Markdown content with frontmatter
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 * @param {Array<Object>} metaData - Array of metadata objects from CSV containing page-specific meta information
 * @returns {string} - Updated markdown content with processed frontmatter
 */
function processFrontmatter(fileContent, filePaths, metaData) {
  const { data: frontmatter, content: markdownBody } = matter(fileContent);

  // 1. Title
  fileContent = processFrontmatterTitle(frontmatter, markdownBody, fileContent, filePaths);

  // 2. Sidebar
  processFrontmatterSidebar(frontmatter, filePaths);

  // 3. Add meta content data to HEAD tag
  processFrontmatterMetaInfo(frontmatter, metaData, filePaths);

  return matter.stringify(fileContent, frontmatter);
}

/**
 * Extracts and sets the title in frontmatter, either from existing frontmatter, H1 heading, or default value
 * @param {Object} frontmatter - Frontmatter object to be updated
 * @param {string} markdownBody - Markdown content without frontmatter
 * @param {string} fileContent - Full markdown content
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 * @returns {string} - Updated markdown content with H1 removed if it was used for title
 */
function processFrontmatterTitle(frontmatter, markdownBody, fileContent, filePaths) {
  const { sourcePath } = filePaths;

  if (!frontmatter.title) {
    const h1Match = markdownBody.match(/^#\s+(.*)/m);
    // Add title from H1 ...
    if (h1Match && h1Match[1]) {
      frontmatter.title = h1Match[1];
      // Delete H1 from content
      fileContent = fileContent.replace(h1Match[0], '').trim();
    } else {
      // Default title
      frontmatter.title = 'Document';
    }
  }

  // Check changelog
  if (sourcePath === CHANGELOG_PATH) {
    frontmatter.title = 'Changelog';
  }

  return fileContent;
}

/**
 * Sets sidebar configuration in frontmatter based on the destination filename
 * @param {Object} frontmatter - Frontmatter object to be updated
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 */
function processFrontmatterSidebar(frontmatter, filePaths) {
  const { destinationPath } = filePaths;
  const destFileName = path.basename(destinationPath, path.extname(destinationPath));

  frontmatter.sidebar =
    destFileName === 'readme' || destFileName === 'index'
      ? { order: 0 }
      : { order: destFileName === 'getting-started' ? 1 : 2 };
}

/**
 * Adds SEO and Open Graph meta information to frontmatter from CSV metadata
 * @param {Object} frontmatter - Frontmatter object to be updated
 * @param {Array<Object>} metaData - Array of metadata objects from CSV containing page-specific meta information
 * @param {Object} filePaths - Object containing source, relative, and destination paths
 */
function processFrontmatterMetaInfo(frontmatter, metaData, filePaths) {
  const { sourcePath, relativePath } = filePaths;

  const filePathObj = path.parse(normalizePathToKebabCase(relativePath));
  let pagePath = `/${filePathObj.dir.replaceAll('\\', '/')}/${filePathObj.name}/`.replaceAll(
    '//',
    '/'
  );

  // index pages are served at their folder path, e.g. /docs/api/index/ -> /docs/api/
  pagePath = pagePath.replace(/\/index\/$/, '/');

  // handle custom page path cases
  if (pagePath === '/readme/') {
    pagePath = '/';
  } else if (sourcePath === CHANGELOG_PATH) {
    pagePath = '/docs/changelog/';
  }

  const metaContent = metaData.find(metaContent => metaContent.pagePath === pagePath) || {};

  frontmatter.description = metaContent.metaDescription || `Documentation for ${relativePath}`;

  // add metainfo if present
  if (metaContent.pagePath) {
    frontmatter.head = frontmatter.head || [];

    const { metaTitle, ogTitle, ogDescription } = metaContent;

    if (metaTitle) {
      frontmatter.head.push({
        tag: 'title',
        content: metaTitle,
      });
    }

    if (ogTitle) {
      frontmatter.head.push({
        tag: 'meta',
        attrs: {
          property: 'og:title',
          content: ogTitle,
        },
      });
    }

    if (ogDescription) {
      frontmatter.head.push({
        tag: 'meta',
        attrs: {
          property: 'og:description',
          content: ogDescription,
        },
      });
    }
  }
}

/**
 * Reads and parses CSV file containing metadata for pages (meta titles, descriptions, OG tags).
 * Validates CSV structure and headers, throws errors if validation fails.
 * @returns {Array<Object>} Array of metadata objects with pagePath, metaTitle, metaDescription, ogTitle, ogDescription
 * @throws {Error} If CSV file cannot be read, has missing required headers, or has parsing errors
 */
function prepareMetadataContent() {
  const csvContent = fs.readFileSync(path.join(APP_LOCATION, '/data/meta-content.csv'), 'utf-8');

  const { data, errors, meta } = Papa.parse(csvContent, {
    header: true,
    skipEmptyLines: true,
    transform: value => value.trim(),
  });

  // Validate that all required headers are present in the CSV file
  const expectedHeaders = ['pagePath', 'metaTitle', 'metaDescription', 'ogTitle', 'ogDescription'];
  const actualHeaders = meta.fields || [];

  const missingHeaders = expectedHeaders.filter(header => !actualHeaders.includes(header));
  if (missingHeaders.length > 0) {
    throw new Error(
      `Missing required CSV headers: ${missingHeaders.join(', ')}\n` +
        `   Expected: ${expectedHeaders.join(', ')}\n` +
        `   Found: ${actualHeaders.join(', ')}`
    );
  }

  // Check for CSV parsing errors (e.g., field mismatch, malformed rows)
  if (errors.length > 0) {
    const errorsLog = errors
      .map(error => `\n  - Row ${error.row}: ${error.message} (${error.type})`)
      .join('');
    throw new Error(`CSV parsing failed with errors:${errorsLog}`);
  }

  console.log(`CSV metadata parsed and validated successfully (${data.length} entries)`);

  return data;
}

// Execute the sync process
syncDocs().catch(error => {
  console.error('An error occurred during sync:', error);

  process.exit(1);
});
