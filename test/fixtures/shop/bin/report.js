const { total } = require("../src/cart")
const { priceOf } = require("../src/price")
console.log(total([]), priceOf({ price: 1 }))
