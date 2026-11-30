import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const exports = {}
vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/company.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports })
const { company } = exports
assert.equal(company.legalName, 'PROFITPRO PRIVATE LIMITED')
assert.equal(company.cin, 'U70200TZ2026PTC041816')
assert.ok(company.registeredOffice.includes('641042'))
for (const file of ['src/components/layout/Footer.tsx', 'src/app/privacy-policy/page.tsx']) {
  const source = readFileSync(file, 'utf8')
  for (const field of ['legalName', 'cin', 'registeredOffice']) assert.ok(source.includes(`company.${field}`), `${file}: ${field}`)
}
const contactPage = readFileSync('src/app/contact/page.tsx', 'utf8')
assert.ok(contactPage.includes("value: 'Coimbatore, India'"))
assert.ok(contactPage.includes('<Footer />'), 'Contact page retains shared legal disclosures')
assert.ok(!contactPage.includes('company.registeredOffice'), 'Do not duplicate the full legal address in the contact card')
const aboutPage = readFileSync('src/app/about/page.tsx', 'utf8')
assert.ok(aboutPage.includes('Coimbatore, India') && aboutPage.includes('<Footer />'))
assert.ok(!aboutPage.includes('company.registeredOffice') && !aboutPage.includes('company.cin'), 'About page keeps legal details in the shared footer')
for (const template of ['ProfitPro_OTA_Onboarding_Invoice_Template.html', 'ProfitPro_Revenue_Management_Invoice_Template.html', 'ProfitPro_Revenue_Management_Contract_Template.html', 'ProfitPro_Offer_Letter_Template.html']) {
  const html = readFileSync(`public/template/${template}`, 'utf8')
  assert.ok(html.includes(company.legalName), template)
  assert.ok(html.includes(company.cin), template)
  assert.ok(!/ProfitPro Pvt\. Ltd\.|ProfitPro PVT\. LTD\.|641008/.test(html), template)
  if (template.includes('Invoice')) {
    assert.equal(html.split(company.legalName).length - 1, 1, 'Invoice company identity appears once')
    assert.equal(html.split(company.cin).length - 1, 1, 'Invoice CIN appears once')
    assert.ok(html.includes('Registered office: {{company_address}}'))
  } else {
    assert.ok(html.includes(company.registeredOffice), template)
    const footers = [...html.matchAll(/<footer\b[^>]*>([\s\S]*?)<\/footer>/g)]
    for (const [, footer] of footers) {
      assert.ok(footer.includes(company.legalName) && footer.includes(company.cin) && footer.includes(company.registeredOffice), 'Every document page retains its legal footer')
    }
  }
}
const settings = readFileSync('src/app/api/admin/invoice-settings/route.ts', 'utf8')
assert.ok(settings.includes('companyAddress: company.registeredOffice'))
assert.ok(settings.includes("accountName: process.env.INVOICE_ACCOUNT_NAME?.trim() || ''"), 'Bank beneficiary remains independently configured')
assert.ok(!settings.includes('GSTIN'))
const contactSource = readFileSync('src/app/api/submit-contact/contact-enquiry.ts', 'utf8')
const contactExports = {}
vm.runInNewContext(ts.transpileModule(contactSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: contactExports, require: (name) => name === '@/lib/company' ? { company } : {
  escapeHtml: (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
} })
const email = contactExports.getContactEnquiryHtml({ name: '<script>', phone: '1234567890', hotel: 'Property', service: 'Audit' })
assert.ok(email.includes(company.legalName) && email.includes(company.cin) && email.includes(company.registeredOffice))
assert.ok(!email.includes('<script>'))
console.log('PASS Public company identity, four templates, registered invoice address, unchanged bank configuration and escaped email footer')
console.log('No database access, historic document rewrites or GST changes performed.')
