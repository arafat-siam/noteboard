import type { ReactNode } from 'react';

function Step({ n, title, why, open, children }: { n: number; title: string; why: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="sharein-step" open={open}>
      <summary>
        <span className="sharein-n">{n}</span>
        <span>
          {title}
          <small>{why}</small>
        </span>
      </summary>
      {children}
    </details>
  );
}

/** Names of buttons and actions in the Shortcuts app. */
const B = ({ children }: { children: ReactNode }) => <b>{children}</b>;

/** How to make the "Add to Noteboard" shortcut, one tap at a time. Names can differ a little between iPadOS versions. */
export function ShortcutSteps({ address, copy }: { address: ReactNode; copy: ReactNode }) {
  return (
    <div className="sharein-steps">
      <h3>Set up the shortcut</h3>
      <p>This takes about 10 minutes and is done once. Tap a step to open it. You can switch between this window and the Shortcuts app at any time.</p>

      <Step n={1} title="Create a new shortcut" why="Give it the name you will see in the share menu" open>
        <ol>
          <li>Open Apple's <B>Shortcuts</B> app.</li>
          <li>Tap <B>+</B> at the top right. An empty shortcut opens.</li>
          <li>Tap its name at the top, then <B>Rename</B>.</li>
          <li>Type <B>Add to Noteboard</B> and confirm.</li>
        </ol>
      </Step>

      <Step n={2} title="Show it in the share menu" why="And accept only PDFs">
        <ol>
          <li>Tap the small <B>ⓘ</B> button, at the bottom or the top of the screen.</li>
          <li>Turn on <B>Show in Share Sheet</B>, then close this panel.</li>
          <li>A block appears at the top: “Receive <B>Images and 18 more</B> input from Share Sheet”. Tap the coloured words “Images and 18 more”. Your wording can be a little different.</li>
          <li>Tap <B>Clear</B>, so that nothing is ticked.</li>
          <li>Tap <B>PDFs</B>, so that only this is ticked, then <B>Done</B>.</li>
        </ol>
        <p className="sharein-check">The block now says: Receive <B>PDFs</B> input from <B>Share Sheet</B>.</p>
      </Step>

      <Step n={3} title="Connect it to Noteboard" why="The longest step: the address and your key">
        <ol>
          <li>Tap <B>Search Actions</B>, type <B>Get Contents of URL</B> and tap the result. A new block appears.</li>
          <li>
            Tap the coloured word <B>URL</B> in the block and paste this address:
            {address}
          </li>
          <li>Tap the small arrow in the same block. Its options open below. If nothing happens, close the keyboard first and tap exactly on the arrow.</li>
          <li>Tap <B>GET</B> next to Method and choose <B>POST</B>.</li>
          <li>Request Body must say <B>JSON</B>. Leave Headers empty.</li>
          <li>
            Tap <B>Add new field</B>, then <B>Text</B>. On the left, type <code>key</code>. On the right, paste your key:
            {copy}
          </li>
          <li>Tap <B>Add new field</B>, then <B>Text</B> again. On the left, type <code>name</code>.</li>
          <li>Tap the right side of this field and choose <B>Shortcut Input</B> above the keyboard. If it is not there, tap <B>Select Variable</B>, then “Shortcut Input” in the first block.</li>
          <li>Tap the “Shortcut Input” you have just added and choose <B>Name</B>.</li>
        </ol>
        <p className="sharein-check">
          Write <code>key</code> and <code>name</code> in small letters. The iPad may change the first letter to a capital, and then it does not work.
        </p>
      </Step>

      <Step n={4} title="Read the answer" why="Noteboard says where the PDF goes">
        <ol>
          <li>Search for <B>Get Dictionary Value</B> and add it.</li>
          <li>The block says: Get <B>Value</B> for <B>Key</B> in <B>Contents of URL</B>. Tap the word <B>Key</B> and type <code>upload</code> in small letters.</li>
          <li>Leave the rest as it is.</li>
        </ol>
      </Step>

      <Step n={5} title="Send the PDF" why="Directly to your Google Drive">
        <ol>
          <li>Add <B>Get Contents of URL</B> a second time, below the other blocks.</li>
          <li>Its address must be <B>Dictionary Value</B>. If it is not filled in, tap <B>URL</B> and choose “Dictionary Value” above the keyboard. Do not paste the address from step 3 here.</li>
          <li>Tap the small arrow to open the options.</li>
          <li>Change Method to <B>PUT</B>.</li>
          <li>Change Request Body to <B>File</B>.</li>
          <li>Tap <B>File</B> and choose <B>Shortcut Input</B>. Do not choose “Name” this time, because this block sends the PDF itself.</li>
        </ol>
      </Step>

      <Step n={6} title="Show a message at the end" why="Then save the shortcut">
        <ol>
          <li>Add <B>Show Notification</B>.</li>
          <li>Tap its text and type: Added to Noteboard.</li>
          <li>Tap <B>Done</B>.</li>
        </ol>
        <p className="sharein-check">From top to bottom you now have five blocks: Receive PDFs, Get Contents of URL (POST), Get Dictionary Value, Get Contents of URL (PUT), Show Notification.</p>
      </Step>

      <Step n={7} title="Try it" why="With a small PDF">
        <ol>
          <li>Open a small PDF in the <B>Files</B> app and tap <B>Share</B>.</li>
          <li>Scroll down the list and tap <B>Add to Noteboard</B>.</li>
          <li>If you are asked for permission, tap <B>Always Allow</B>.</li>
          <li>Return to Noteboard. After the next sync, the PDF is in the folder “Shared to Noteboard”.</li>
        </ol>
      </Step>

      <Step n={8} title="If it does not work" why="The usual reasons">
        <ul>
          <li>An error about the address or URL: check steps 3 and 4. The words key, name and upload need small letters.</li>
          <li>The message appears, but there is no PDF: check in step 5 that the file is “Shortcut Input” and not “Name”. Then tap “Sync now” in the account panel.</li>
          <li>“Add to Noteboard” is not in the share menu: check step 2. It appears only for PDFs. At the end of the list, <B>Edit Actions</B> lets you move it to the top.</li>
          <li>Close and open this window: if Google or the sign-in was the problem, it is shown at the top.</li>
        </ul>
      </Step>
    </div>
  );
}
