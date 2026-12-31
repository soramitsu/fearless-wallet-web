export * from 'domutils-upstream';

// domutils 4 stopped re-exporting these checks of domhandler. cheerio-select 2 and css-select 5 still take them from here.
export { hasChildren, isCDATA, isComment, isDocument, isTag, isText } from 'domhandler';
