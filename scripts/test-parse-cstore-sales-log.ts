import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseCstoreSalesLogHtml, salesLogUnleaded } from '../lib/parse-cstore-sales-log'

const HTML = `
<html><body>
<h1>Gas reports</h1>
<p>Report Type Sales Log</p>
<table>
<tr><th>Date</th><th>Day</th><th colspan="3">Regular</th><th colspan="3">Plus</th><th colspan="3">Super</th><th colspan="3">Diesel</th></tr>
<tr><th>Date</th><th>Day</th><th>Volume</th><th>Amount</th><th>Price</th><th>Volume</th><th>Amount</th><th>Price</th><th>Volume</th><th>Amount</th><th>Price</th><th>Volume</th><th>Amount</th><th>Price</th></tr>
<tr>
<td><div>12/8/2026</div></td><td>Tuesday</td>
<td>8678.055</td><td>$32,889.68</td><td>$3.79</td>
<td>0.000</td><td>$0.00</td><td>$0.00</td>
<td>0.000</td><td>$0.00</td><td>$0.00</td>
<td>3755.133</td><td>$14,231.93</td><td>$3.79</td>
</tr>
<tr>
<td><div>12/9/2026</div></td><td>Wednesday</td>
<td>7793.907</td><td>$29,538.79</td><td>$3.79</td>
<td>0.000</td><td>$0.00</td><td>$0.00</td>
<td>1.500</td><td>$5.00</td><td>$3.79</td>
<td>4768.198</td><td>$18,071.47</td><td>$3.79</td>
</tr>
<tr><td>Totals</td><td></td><td>16,471.962</td></tr>
</table>
</body></html>
`

describe('Cstore sales log', () => {
  it('reads each day and skips the totals row', () => {
    const parsed = parseCstoreSalesLogHtml(HTML)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.days.length, 2)
    assert.equal(parsed.days[0].date, '2026-12-08')
    assert.equal(parsed.days[0].regularLitres, 8678.055)
    assert.equal(parsed.days[0].dieselLitres, 3755.133)
    assert.equal(parsed.days[1].date, '2026-12-09')
    assert.equal(salesLogUnleaded(parsed.days[1]), 7795.407)
    assert.equal(parsed.days[1].dieselLitres, 4768.198)
  })

  it('refuses a page that is not the sales log', () => {
    const parsed = parseCstoreSalesLogHtml('<html>Daily Report</html>')
    assert.equal(parsed.ok, false)
  })
})
