# MF-5 manual check

On a disposable database, sign in as staff and create a bill. Cancel the PDF dialog after it saves, then use Save & Print and Save & New on the unchanged draft. Repeat after a print failure. Verify each retry succeeds without an edit permission error and only one invoice, payment set and stock outflow exists. Change a line after the commit and verify Save & Print and Save & New take the normal permission- and lock-checked edit path and do not print or start a new bill if saving fails. Repeat with Ctrl+P and with a resumed parked draft.
