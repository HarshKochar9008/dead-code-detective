const { destructured } = require("./lib/object");
const named = require("./lib/named");

module.exports = () => [destructured(), named.viaProperty()];
