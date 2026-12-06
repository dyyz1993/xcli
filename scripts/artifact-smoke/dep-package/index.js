// The one function the plugin with a dependency calls.
module.exports = (text, width) => String(text).padStart(width, '.');
