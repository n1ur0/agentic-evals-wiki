// Agentic Evals Wiki — search page filter (progressive enhancement, one script).
// It only hides links that are already in the HTML; with scripting off every
// entry stays a working link. No dependencies, no network requests.
(function () {
  'use strict'
  var input = document.getElementById('search-q')
  var status = document.getElementById('search-status')
  if (!input || !status) return
  var groups = Array.prototype.slice.call(document.querySelectorAll('.search-group'))
  var items = Array.prototype.slice.call(document.querySelectorAll('.search-item'))
  var empty = document.getElementById('search-empty')

  function normalise(value) {
    return String(value == null ? '' : value).trim().toLowerCase().replace(/\s+/g, ' ')
  }

  var labels = items.map(function (item) {
    var link = item.querySelector('a')
    return normalise(link ? link.textContent : item.textContent)
  })

  function apply() {
    var q = normalise(input.value)
    // A full name wins: typing an exact entry name shows that name and no others.
    var exact = q !== '' && labels.indexOf(q) !== -1
    var shown = 0
    for (var i = 0; i < items.length; i++) {
      var hit = q === '' || (exact ? labels[i] === q : labels[i].indexOf(q) !== -1)
      items[i].hidden = !hit
      if (hit) shown++
    }
    for (var g = 0; g < groups.length; g++) {
      var any = false
      var children = groups[g].querySelectorAll('.search-item')
      for (var c = 0; c < children.length; c++) {
        if (!children[c].hidden) {
          any = true
          break
        }
      }
      groups[g].hidden = q !== '' && !any
    }
    status.textContent = q === '' ? items.length + ' entries' : shown + ' of ' + items.length + ' entries'
    if (empty) empty.hidden = !(q !== '' && shown === 0)
  }

  input.addEventListener('input', apply)
  input.addEventListener('search', apply)
  if (input.form) {
    input.form.addEventListener('submit', function (event) {
      event.preventDefault()
      apply()
    })
  }
  try {
    var initial = new URLSearchParams(window.location.search).get('q')
    if (initial) input.value = initial
  } catch (err) {}
  apply()
})()
