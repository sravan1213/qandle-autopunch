#!/usr/bin/env python3
"""Builds shortcut/Qandle.shortcut: an Apple Shortcut that clocks in/out of Qandle on its own.

The first run asks for your email, password, Qandle URL and a mode for each punch, and saves them to
Shortcuts/Qandle/config.json (iCloud Drive, or On My iPhone). No GitHub, no server. Settings in the
manual-run menu changes them.

Flow (same rules as src/punch.js, see docs/endpoints.md):
  1. Which punch: the input text "in"/"out" if an automation passes one, else before 13:00 is "in".
     Input "status" logs in and shows Qandle's state without punching. Run by hand with no input,
     it shows a menu (Status / Clock in / Clock out), and a menu pick ignores the mode.
  2. Mode for that punch: off -> stop; remind -> notification only; ask -> confirm alert; auto -> go.
  3. POST auth/login (form) -> data.accessToken.
  4. GET timeattendance/employee/clockin-time; punch only if it moves you the right way
     (Qandle's punch is a toggle): in needs can_clock_in; out needs !can_clock_in and clock_in_second > 0.
  5. POST timeattendance/employee/clockinout (with shift_date when shift_date_popup is set).
  6. Read the state again (after 5 s, then 10 s more) and notify success or failure.

Run:  python3 -I shortcut/build.py   (writes Qandle.unsigned.shortcut, then signs it with `shortcuts sign`)
"""
import plistlib
import re
import subprocess
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
OBJ = '￼'  # where a variable sits in a Shortcuts text field
CONFIG_PATH = 'Qandle/config.json'  # inside the Shortcuts folder

# Decision patterns over the state line "<action>|can=<can_clock_in>|sec=<clock_in_second>|pop=<shift_date_popup>".
# Booleans may render as 1/0, true/false or Yes/No depending on iOS, so accept all three.
T, F = '(1|true|yes)', '(0|false|no)'
PUNCH_NEEDED = rf'(?i)^in\|can={T}\||^out\|can={F}\|sec=[1-9]'
NEEDS_SHIFT_DATE = rf'(?i)^in\|.*\|pop={T}$'
# After punching: in failed if Qandle still offers Clock In or the counter isn't running; out failed if still running.
VERIFY_FAILED = rf'(?i)^in\|(can={T}\||can=[^|]*\|sec=(0[^|]*)?\|)|^out\|can={F}\|sec=[1-9]'
MORNING = r'^(0\d|1[0-2])$'  # HH before 13
CLOCKED_IN = rf'(?i)\|can={F}\|sec=[1-9]'

# 'after' clock-out mode: punch once WORK_HOURS are done, plus a random 0..JITTER_MIN minutes.
WORK_HOURS = 9
JITTER_MIN = 10
LOOKAHEAD_MIN = 25  # a run waits for the mark only if it's this close; run the automation every 20 min
# Over minutes (worked minus WORK_HOURS) as Shortcuts writes a number: "-12.58", "-12,58", "3", "1,234".
STILL_TO_GO = r'^\s*[-\u2212]'
WITHIN_LOOKAHEAD = rf'^\s*[-\u2212]({"|".join(str(n) for n in range(LOOKAHEAD_MIN))})([.,]\d*)?\s*$'


def self_test():
    def m(p, s):
        return re.search(p, s) is not None
    state = lambda a, can, sec, pop='false': f'{a}|can={can}|sec={sec}|pop={pop}'
    for yes, no in (('1', '0'), ('true', 'false'), ('Yes', 'No')):
        assert m(PUNCH_NEEDED, state('in', yes, '0'))            # not in, Clock In offered -> punch
        assert not m(PUNCH_NEEDED, state('in', no, '120'))       # already in
        assert not m(PUNCH_NEEDED, state('in', no, '0'))         # Clock In not offered
        assert m(PUNCH_NEEDED, state('out', no, '32400'))        # in -> punch out
        assert not m(PUNCH_NEEDED, state('out', yes, '0'))       # already out
        assert not m(PUNCH_NEEDED, state('out', no, '0'))
        assert m(NEEDS_SHIFT_DATE, state('in', yes, '0', yes))
        assert not m(NEEDS_SHIFT_DATE, state('in', yes, '0', no))
        assert not m(VERIFY_FAILED, state('in', no, '3'))        # clocked in
        assert m(VERIFY_FAILED, state('in', yes, '0'))
        assert m(VERIFY_FAILED, state('in', no, '0'))
        assert m(VERIFY_FAILED, state('in', no, ''))
        assert not m(VERIFY_FAILED, state('out', yes, '0'))      # clocked out
        assert not m(VERIFY_FAILED, state('out', no, '0'))
        assert m(VERIFY_FAILED, state('out', no, '32405'))
    assert not m(PUNCH_NEEDED, 'in|can=|sec=|pop=')               # missing data never punches
    assert not m(PUNCH_NEEDED, 'out|can=|sec=|pop=')
    assert m(CLOCKED_IN, 'in|can=No|sec=120|pop=No') and not m(CLOCKED_IN, 'in|can=Yes|sec=0|pop=No')
    assert m(STILL_TO_GO, '-12.5') and not m(STILL_TO_GO, '3.25') and not m(STILL_TO_GO, '0')
    assert m(WITHIN_LOOKAHEAD, '-24.98') and m(WITHIN_LOOKAHEAD, '-0.5') and m(WITHIN_LOOKAHEAD, '-3,5')
    assert not m(WITHIN_LOOKAHEAD, '-25') and not m(WITHIN_LOOKAHEAD, '-120.5') and not m(WITHIN_LOOKAHEAD, '5')
    assert m(MORNING, '08') and m(MORNING, '12') and not m(MORNING, '13') and not m(MORNING, '18')


# ---- plist building blocks ---------------------------------------------------------------------

def var(name, key=None):
    ref = {'Type': 'Variable', 'VariableName': name}
    if key:
        ref['Aggrandizements'] = [{'Type': 'WFDictionaryValueVariableAggrandizement', 'DictionaryKey': key}]
    return ref


def out(action, key=None):
    ref = {'Type': 'ActionOutput', 'OutputUUID': action['_uuid'], 'OutputName': action['_out']}
    if key:
        ref['Aggrandizements'] = [{'Type': 'WFDictionaryValueVariableAggrandizement', 'DictionaryKey': key}]
    return ref


SHORTCUT_INPUT = {'Type': 'ExtensionInput'}
CURRENT_DATE = {'Type': 'CurrentDate'}


def attachment(ref):
    return {'Value': ref, 'WFSerializationType': 'WFTextTokenAttachment'}


def text(*parts):
    """A text field mixing literal strings and variable refs."""
    s, ranges = '', {}
    for p in parts:
        if isinstance(p, str):
            s += p
        else:
            ranges[f'{{{len(s.encode("utf-16-le")) // 2}, 1}}'] = p
            s += OBJ
    return {'Value': {'string': s, 'attachmentsByRange': ranges}, 'WFSerializationType': 'WFTextTokenString'}


def fields(*pairs):
    """Dictionary field (headers, form, JSON): pairs of (key, text-parts tuple)."""
    items = [{'WFItemType': 0, 'WFKey': text(k), 'WFValue': text(*v)} for k, v in pairs]
    return {'Value': {'WFDictionaryFieldValueItems': items}, 'WFSerializationType': 'WFDictionaryFieldValue'}


class Builder:
    def __init__(self):
        self.actions = []

    def add(self, ident, out_name=None, **params):
        a = {'WFWorkflowActionIdentifier': f'is.workflow.actions.{ident}', 'WFWorkflowActionParameters': params}
        if out_name:
            params['UUID'] = str(uuid.uuid4()).upper()
            a['_uuid'], a['_out'] = params['UUID'], out_name
        self.actions.append(a)
        return a

    # Actions used below
    def text(self, *parts):
        return self.add('gettext', 'Text', WFTextActionText=text(*parts))

    def set_var(self, name, ref):
        self.add('setvariable', WFVariableName=name, WFInput=attachment(ref))

    def ask(self, question, default_parts, name):
        """Ask for Input (text), pre-filled with default_parts, stored in a variable."""
        a = self.add('ask', 'Provided Input', WFAskActionPrompt=question, WFInputType='Text',
                     WFAskActionDefaultAnswer=text(*default_parts), WFAllowsMultilineText=False)
        self.set_var(name, out(a))

    def get_file(self, path):
        """Get File from the Shortcuts folder in iCloud Drive (or On My iPhone); no value if missing."""
        return self.add('documentpicker.open', 'File', WFGetFilePath=text(path), WFShowFilePicker=False,
                        WFFileErrorIfNotFound=False)

    def save_file(self, ref, path):
        self.add('documentpicker.save', 'Saved File', WFInput=attachment(ref), WFAskWhereToSave=False,
                 WFFileDestinationPath=text(path), WFSaveFileOverwrite=True)

    def dictionary(self, *pairs):
        return self.add('dictionary', 'Dictionary', WFItems=fields(*pairs))

    def format_date(self, fmt):
        return self.add('format.date', 'Formatted Date', WFDateFormatStyle='Custom', WFDateFormat=fmt,
                        WFDate=text(CURRENT_DATE))

    def match(self, pattern, *parts):
        return self.add('text.match', 'Matches', WFMatchTextPattern=pattern, WFMatchTextCaseSensitive=False,
                        text=text(*parts))

    def request(self, method, url_parts, headers, body_type=None, body=None):
        p = dict(WFURL=text(*url_parts), WFHTTPMethod=method, ShowHeaders=True, WFHTTPHeaders=fields(*headers))
        if body_type:
            p['WFHTTPBodyType'] = body_type
            p['WFFormValues' if body_type == 'Form' else 'WFJSONValues'] = body
        resp = self.add('downloadurl', 'Contents of URL', **p)
        return self.add('detect.dictionary', 'Dictionary', WFInput=attachment(out(resp)))

    def dict_value(self, ref, key):
        return self.add('getvalueforkey', 'Dictionary Value', WFGetDictionaryValueType='Value',
                        WFDictionaryKey=key, WFInput=attachment(ref))

    def notify(self, title, *body):
        self.add('notification', WFNotificationActionTitle=text(title) if isinstance(title, str) else text(*title),
                 WFNotificationActionBody=text(*body))

    def say(self, parts):
        """Show Result (a dialog when run by hand, a banner from an automation) and return it as output."""
        self.add('showresult', Text=text(*parts))
        self.add('output', WFOutput=text(*parts))

    def stop(self):
        self.add('exit')

    def menu(self, prompt, items, name, manual=False):
        """Choose from Menu; each item sets variable `name` to its word (and Manual=yes if asked)."""
        gid = str(uuid.uuid4()).upper()
        self.add('choosefrommenu', GroupingIdentifier=gid, WFControlFlowMode=0, WFMenuPrompt=prompt,
                 WFMenuItems=[title for title, _ in items])
        for title, word in items:
            self.add('choosefrommenu', GroupingIdentifier=gid, WFControlFlowMode=1, WFMenuItemTitle=title)
            self.set_var(name, out(self.text(word)))
            if manual:
                self.set_var('Manual', out(self.text('yes')))
        self.add('choosefrommenu', 'Menu Result', GroupingIdentifier=gid, WFControlFlowMode=2)

    def wait(self, seconds):
        self.add('delay', WFDelayTime=seconds)

    # If blocks. cond: 100 has any value, 101 has no value, 4 is (text).
    # Shortcuts on macOS 27 drops the comparison text of an "is" condition from a generated file
    # (the If shows "Pick is ___" and fails), so "is" becomes Match Text plus "has any value".
    def if_(self, ref, cond, value=None):
        if cond == 4:
            ref, cond, value = out(self.match(rf'(?i)^\s*{re.escape(value)}\s*$', ref)), 100, None
        gid = str(uuid.uuid4()).upper()
        p = {'GroupingIdentifier': gid, 'WFControlFlowMode': 0, 'WFCondition': cond,
             'WFInput': {'Type': 'Variable', 'Variable': attachment(ref)}}
        if value is not None:
            p['WFConditionalActionString'] = value
        self.add('conditional', **p)
        return gid

    def else_(self, gid):
        self.add('conditional', GroupingIdentifier=gid, WFControlFlowMode=1)

    def end(self, gid):
        self.add('conditional', 'If Result', GroupingIdentifier=gid, WFControlFlowMode=2)


def build():
    b = Builder()
    api_headers = lambda: [('Accept', ('application/json',)), ('device', ('website',))]
    auth_headers = lambda: api_headers() + [('Authorization', ('Bearer ', var('Token')))]

    # Settings live in Shortcuts/Qandle/config.json. The first run (no file yet) and the menu's
    # Settings item ask for them; later runs just read the file.
    b.set_var('ConfigFile', out(b.get_file(CONFIG_PATH)))
    b.set_var('Config', out(b.add('detect.dictionary', 'Dictionary', WFInput=attachment(var('ConfigFile')))))
    b.set_var('Pick', SHORTCUT_INPUT)
    g = b.if_(var('ConfigFile'), 101)
    b.set_var('Pick', out(b.text('settings')))
    b.end(g)
    g = b.if_(var('Pick'), 101)
    b.menu('Qandle', [('Status (no punch)', 'status'), ('Clock in', 'in'), ('Clock out', 'out'),
                      ('Settings', 'settings')], 'Pick', manual=True)
    b.end(g)
    g = b.if_(var('Pick'), 4, 'settings')
    b.ask('Qandle login email', (var('Config', 'email'),), 'NewEmail')
    b.ask('Qandle password (kept in Shortcuts/Qandle/config.json)', (var('Config', 'password'),), 'NewPassword')
    g2 = b.if_(var('Config', 'base'), 101)
    b.set_var('OldBase', out(b.text('https://')))
    b.else_(g2)
    b.set_var('OldBase', out(b.text(var('Config', 'base'))))
    b.end(g2)
    b.ask('Qandle address, e.g. https://yourcompany.qandle.com (no slash at the end)', (var('OldBase'),), 'NewBase')
    modes = [('Auto: punch without asking', 'auto'), ('Ask: confirm first', 'ask'),
             ('Remind: notification only', 'remind'), ('Off', 'off')]
    b.menu('Clock-in mode', modes, 'NewInMode')
    b.menu('Clock-out mode', [(f'After {WORK_HOURS} hours worked, up to {JITTER_MIN} min later at random', 'after')]
           + modes, 'NewOutMode')
    saved = b.dictionary(('email', (var('NewEmail'),)), ('password', (var('NewPassword'),)),
                         ('base', (var('NewBase'),)), ('in_mode', (var('NewInMode'),)),
                         ('out_mode', (var('NewOutMode'),)))
    b.save_file(out(saved), CONFIG_PATH)
    b.notify('Qandle settings saved', 'Clock-in: ', var('NewInMode'), ', clock-out: ', var('NewOutMode'),
             '. Run Qandle again and pick Status to test the login.')
    b.stop()
    b.end(g)
    for key, name in (('email', 'Email'), ('password', 'Password'), ('base', 'Base'),
                      ('in_mode', 'InMode'), ('out_mode', 'OutMode')):
        b.set_var(name, out(b.text(var('Config', key))))

    # 1. Which punch: by time of day, unless an automation passed "in" or "out".
    hour = b.format_date('HH')
    morning = b.match(MORNING, out(hour))
    g = b.if_(out(morning), 100)
    b.set_var('Action', out(b.text('in')))
    b.else_(g)
    b.set_var('Action', out(b.text('out')))
    b.end(g)
    # Automations pass "in", "out" or "status"; by hand, the menu above chose.
    for word in ('in', 'out'):
        g = b.if_(var('Pick'), 4, word)
        b.set_var('Action', out(b.text(word)))
        b.end(g)

    # 2. Mode for this punch.
    g = b.if_(var('Action'), 4, 'in')
    b.set_var('Mode', out(b.text(var('InMode'))))
    b.else_(g)
    b.set_var('Mode', out(b.text(var('OutMode'))))
    b.end(g)
    # A menu pick is you asking, so don't ask again or just remind.
    g = b.if_(var('Manual'), 100)
    b.set_var('Mode', out(b.text('auto')))
    b.end(g)
    # "status": log in and show Qandle's state, never punch. Good for a first test.
    g = b.if_(var('Pick'), 4, 'status')
    b.set_var('Mode', out(b.text('status')))
    b.end(g)
    g = b.if_(var('Mode'), 4, 'off')
    b.stop()
    b.end(g)
    g = b.if_(var('Mode'), 4, 'remind')
    b.notify(('Clock-', var('Action'), ' reminder'), 'Time to clock-', var('Action'), ' on Qandle.')
    b.stop()
    b.end(g)
    g = b.if_(var('Mode'), 4, 'ask')
    b.add('alert', WFAlertActionTitle=text('Qandle'), WFAlertActionMessage=text('Clock-', var('Action'), ' now?'),
          WFAlertActionCancelButtonShown=True)
    b.end(g)

    # 3. Log in.
    login = b.request('POST', (var('Base'), '/auth/login'), api_headers(), 'Form',
                      fields(('email', (var('Email'),)), ('password', (var('Password'),))))
    b.set_var('Login', out(login))
    b.set_var('Token', out(b.dict_value(var('Login'), 'data.accessToken')))
    g = b.if_(var('Token'), 101)
    b.say(('Qandle login failed: ', var('Login', 'message'),
           '\nRun Qandle and pick Settings to fix the email, password or address. Accounts that need an OTP can\'t be automated.'))
    b.stop()
    b.end(g)

    def read_state(name):
        status = b.request('GET', (var('Base'), '/timeattendance/employee/clockin-time'), auth_headers())
        b.set_var(f'{name}Data', out(b.dict_value(out(status), 'data')))
        d = f'{name}Data'
        b.set_var(name, out(b.text(var('Action'), '|can=', var(d, 'can_clock_in'), '|sec=', var(d, 'clock_in_second'),
                                   '|pop=', var(d, 'shift_date_popup'))))

    # 4. Punch only if it moves you the way Action wants.
    read_state('State')
    # Minutes past the WORK_HOURS mark (negative = still to go), for the 'after' clock-out mode.
    over = b.add('math', 'Calculation Result', WFInput=text(var('StateData', 'clock_in_second')),
                 WFMathOperation='-', WFMathOperand=WORK_HOURS * 3600)
    b.set_var('OverSec', out(over))
    b.set_var('OverMin', out(b.add('math', 'Calculation Result', WFInput=text(out(over)),
                                   WFMathOperation='÷', WFMathOperand=60)))
    g = b.if_(var('Mode'), 4, 'status')
    # How long you've been clocked in, from the running counter (seconds), as hours with one decimal.
    hours = b.add('math', 'Calculation Result', WFInput=text(var('StateData', 'clock_in_second')),
                  WFMathOperation='÷', WFMathOperand=3600)
    hours_text = b.add('format.number', 'Formatted Number', WFNumber=text(out(hours)), WFNumberFormatDecimalPlaces=1)
    g2 = b.if_(out(b.match(CLOCKED_IN, var('State'))), 100)
    b.set_var('Now', out(b.text('Clocked in, for ', out(hours_text), ' h')))
    b.else_(g2)
    b.set_var('Now', out(b.text('Not clocked in')))
    b.end(g2)
    g2 = b.if_(out(b.match(PUNCH_NEEDED, var('State'))), 100)
    b.set_var('Would', out(b.text('would punch')))
    b.else_(g2)
    b.set_var('Would', out(b.text('would do nothing')))
    b.end(g2)
    g2 = b.if_(out(b.match(STILL_TO_GO, var('OverMin'))), 100)
    left = b.add('math', 'Calculation Result', WFInput=text(var('OverMin')), WFMathOperation='×', WFMathOperand=-1)
    left_text = b.add('format.number', 'Formatted Number', WFNumber=text(out(left)), WFNumberFormatDecimalPlaces=0)
    b.set_var('Mark', out(b.text(f'{WORK_HOURS} h mark in ', out(left_text), ' min')))
    b.else_(g2)
    b.set_var('Mark', out(b.text(f'{WORK_HOURS} h mark reached')))
    b.end(g2)
    b.say(('Qandle: login OK\n', var('Now'), '. ', var('Mark'), '.\nClock-', var('Action'), ' now ', var('Would'),
           '.\nModes: clock-in ', var('InMode'), ', clock-out ', var('OutMode'), '.\n\n(', var('State'), ')'))
    b.stop()
    b.end(g)
    def nothing_to_do():
        g = b.if_(out(b.match(PUNCH_NEEDED, var('State'))), 101)
        g2 = b.if_(var('Mode'), 4, 'after')  # runs every 20 min in this mode, so stay quiet
        b.add('output', WFOutput=text('Clock-out: nothing to do (', var('State'), ')'))
        b.end(g2)
        b.notify(('Clock-', var('Action'), ': nothing to do'),
                 'Already done, or Qandle isn\'t offering it right now (', var('State'), ').')
        b.stop()
        b.end(g)

    nothing_to_do()

    # 'after' mode: clock out once WORK_HOURS are done, plus a random 0..JITTER_MIN minutes. Each run
    # looks LOOKAHEAD_MIN ahead: closer than that it waits for the mark, further it quietly stops and
    # leaves it to a later automation run.
    g = b.if_(var('Mode'), 4, 'after')
    g2 = b.if_(out(b.match(STILL_TO_GO, var('OverMin'))), 100)
    g3 = b.if_(out(b.match(WITHIN_LOOKAHEAD, var('OverMin'))), 100)
    wait_left = b.add('math', 'Calculation Result', WFInput=text(var('OverSec')), WFMathOperation='×',
                      WFMathOperand=-1)
    b.add('delay', WFDelayTime=attachment(out(wait_left)))
    b.else_(g3)
    b.add('output', WFOutput=text(f'Clock-out: {WORK_HOURS} h not done yet (', var('OverMin'), ' min)'))
    b.end(g3)
    b.end(g2)
    jitter = b.add('number.random', 'Random Number', WFRandomNumberMinimum=0, WFRandomNumberMaximum=JITTER_MIN * 60)
    b.add('delay', WFDelayTime=attachment(out(jitter)))
    read_state('State')  # you may have clocked out by hand while it waited
    nothing_to_do()
    b.end(g)

    # 5. Punch.
    g = b.if_(out(b.match(NEEDS_SHIFT_DATE, var('State'))), 100)
    day = b.format_date('dd-MM-yyyy')
    b.set_var('Punch', out(b.request('POST', (var('Base'), '/timeattendance/employee/clockinout'), auth_headers(),
                                     'JSON', fields(('shift_date', (out(day),))))))
    b.else_(g)
    b.set_var('Punch', out(b.request('POST', (var('Base'), '/timeattendance/employee/clockinout'), auth_headers())))
    b.end(g)
    g = b.if_(var('Punch', 'status'), 4, 'error')
    b.notify(('Clock-', var('Action'), ' failed'), var('Punch', 'message'))
    b.stop()
    b.end(g)

    # 6. Confirm from Qandle's side: look after 5 s, and once more after 10 s if needed.
    b.wait(5)
    read_state('After')
    g1 = b.if_(out(b.match(VERIFY_FAILED, var('After'))), 100)
    b.wait(10)
    read_state('After')
    g2 = b.if_(out(b.match(VERIFY_FAILED, var('After'))), 100)
    b.notify(('Clock-', var('Action'), ': check Qandle'), 'Punch sent, but Qandle now says ', var('After'), '.')
    b.stop()
    b.end(g2)
    b.end(g1)
    b.notify(('Clocked ', var('Action')), 'Done at ', out(b.format_date('HH:mm')), '.')

    for a in b.actions:
        a.pop('_uuid', None)
        a.pop('_out', None)
    return {
        'WFWorkflowActions': b.actions,
        'WFWorkflowClientVersion': '2607.0.0',
        'WFWorkflowMinimumClientVersion': 900,
        'WFWorkflowMinimumClientVersionString': '900',
        'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4282601983, 'WFWorkflowIconGlyphNumber': 59511},
        'WFWorkflowHasShortcutInputVariables': True,
        'WFWorkflowInputContentItemClasses': ['WFStringContentItem'],
        'WFWorkflowOutputContentItemClasses': ['WFStringContentItem'],
        'WFWorkflowTypes': [],
        'WFQuickActionSurfaces': [],
    }


def main():
    self_test()
    unsigned = HERE / 'Qandle.unsigned.shortcut'
    signed = HERE / 'Qandle.shortcut'
    with open(unsigned, 'wb') as f:
        plistlib.dump(build(), f, fmt=plistlib.FMT_BINARY)
    print(f'wrote {unsigned}')
    if '--no-sign' in sys.argv:
        return
    subprocess.run(['shortcuts', 'sign', '--mode', 'anyone', '--input', str(unsigned), '--output', str(signed)],
                   check=True)
    print(f'signed {signed}')


if __name__ == '__main__':
    main()
