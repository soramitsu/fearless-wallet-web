'use strict';

const { hasChildren, isCDATA, isComment, isDocument, isTag, isText } = require('domhandler');

// domutils 4 stopped re-exporting these checks of domhandler. cheerio-select 2 and css-select 5 still take them from here.
module.exports = Object.freeze({ ...require('domutils-upstream'), hasChildren, isCDATA, isComment, isDocument, isTag, isText });
