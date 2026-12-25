# Releasing Tilth for a Mac

The GitHub job in `.github/workflows/macos.yml` builds one disk image for Apple silicon and Intel, for macOS 13 or later. It is on the run's page as `tilth-disk-image` for 14 days (`tilth-disk-image-intel` is the same app, built on an Intel Mac and always signed ad hoc).

- Without the secrets below the app is signed ad hoc. macOS blocks its first start until the user allows it.
- With them, a push to `main` and a run started by hand are signed and notarized, and Tilth opens like any other app. A pull request never gets the keys, so its build is always ad hoc.

## Signing and notarizing

You need a paid Apple Developer account and a Mac. A free account cannot notarize.

1. **Account.** Join the Apple Developer Program at <https://developer.apple.com/programs/>. The person who joins is the Account Holder, and only they can make the certificate in step 3.
2. **Certificate request.** On the Mac, open Keychain Access. In its menu choose Certificate Assistant, Request a Certificate From a Certificate Authority. Enter your email address, choose Saved to disk, and save the file.
3. **Certificate.** At <https://developer.apple.com/account/resources/certificates/list> press +, choose **Developer ID Application**, and upload the request. Download the certificate and double-click it, so that it goes into your keychain.
4. **Export it.** In Keychain Access open My Certificates, right-click "Developer ID Application: ..." and export it as a `.p12` file with a password. It must have a private key under it. If it has none, you are not on the Mac that made the request.
5. **Make it text.** In Terminal: `openssl base64 -A -in certificate.p12 -out certificate.txt`
6. **App password.** At <https://account.apple.com>, under Sign-In and Security, App-Specific Passwords, make one for Tilth.
7. **Team ID.** At <https://developer.apple.com/account>, under Membership details: ten letters and digits.
8. **Secrets.** On GitHub open the repository's Settings, Secrets and variables, Actions, and add:

   | Secret | What goes in it |
   |---|---|
   | `APPLE_CERTIFICATE` | everything in `certificate.txt` |
   | `APPLE_CERTIFICATE_PASSWORD` | the password from step 4 |
   | `APPLE_SIGNING_IDENTITY` | the certificate's full name, "Developer ID Application: Name (TEAMID)". It may be left out |
   | `APPLE_ID` | the email address of your Apple account |
   | `APPLE_PASSWORD` | the app password from step 6, not your own |
   | `APPLE_TEAM_ID` | the team ID from step 7 |

9. **Delete** `certificate.p12` and `certificate.txt`, or keep the `.p12` somewhere safe. Whoever has it and its password can sign apps as you.
10. **Try it.** On GitHub open Actions, macOS, Run workflow. "Pack, sign and notarize" should run, and "Install and use" should say "signed and notarized". The first notarization can take much longer than later ones.

If a secret is missing, the job stops and says which. The certificate runs out after some years. Apps already notarized go on working, and the secret then needs a new one.

## Opening the unsigned app until then

Since macOS 15, right-clicking the app and choosing Open no longer gets past the block. On macOS 15 and later:

1. If Tilth is already running, click its icon in the menu bar and choose Quit. Closing its window is not enough: while the old Tilth runs, opening the new one only brings the old one back.
2. Open the disk image and drag Tilth to Applications. If one is there already, choose Replace, not Keep Both.
3. Open Tilth. macOS says it could not check it. Press Done, not Move to Trash.
4. Open System Settings, Privacy & Security, and scroll down to Security. Beside the line about Tilth press **Open Anyway**.
5. Confirm with Open Anyway or Open, and your password.

This is needed once for each download. Two more things to know while the app is unsigned:

- After an update macOS may forget the permission that lets Tilth read window titles, though Tilth still shows as on in System Settings. It is under Privacy & Security: Accessibility up to macOS 26, Device Control and Data Access on macOS 27.0 to 27.2, System & App Protection Override from 27.3. Take Tilth out with the minus button, then add it again.
- Open Tilth from Applications, not from the disk image. Launch at login works only from there.
