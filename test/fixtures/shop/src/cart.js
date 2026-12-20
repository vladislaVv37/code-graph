const { priceOf } = require("./price")
function total(items) {
  return items.reduce((sum, item) => sum + priceOf(item), 0)
}
module.exports = { total }
