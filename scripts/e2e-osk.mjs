// E2E: the on-screen keyboard opens for text inputs in settings, including
// autofocused dialog inputs and inputs the tray would overlap once it opens
// (the tap that focuses them must not dismiss the tray it just opened).
import { launchApp, newUserData, cleanupUserData } from './e2e-lib.mjs'

const userData = newUserData('osl-osk-')
const { app, page } = await launchApp({ userData })
let failed = false

const tray = page.locator('.osl-osk-tray')
async function expectTray(label, visible) {
  await page.waitForTimeout(400)
  const ok = (await tray.count()) === (visible ? 1 : 0)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) failed = true
}

try {
  await page.getByLabel('Settings').click()
  const sheet = page.locator('.animate-sheet-up')

  await page.getByRole('button', { name: 'Add family member', exact: true }).click()
  await expectTray('family dialog opens keyboard (autofocus)', true)
  await page.getByPlaceholder('Name').click()
  await expectTray('family name tap keeps keyboard', true)
  await page.getByPlaceholder('Name').fill('Emma')
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  await sheet.getByRole('button', { name: 'Calendars', exact: true }).click()
  await page.getByPlaceholder('https://… .ics feed URL').click()
  await expectTray('ics feed URL input', true)

  await sheet.getByRole('button', { name: 'Chores', exact: true }).click()
  await page.getByRole('button', { name: 'Add chore' }).click()
  await expectTray('chore dialog opens keyboard (autofocus)', true)
} finally {
  await app.close()
  cleanupUserData(userData)
}
process.exit(failed ? 1 : 0)
