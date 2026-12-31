import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { autoCorrectStaffBadgeTextColor, contrastRatio, readableForeground } from '../lib/community-chat-contrast.ts';
import { STAFF_ROLE_APPEARANCE } from '../../api-server/src/lib/staff-styling.ts';
import { getThemeTokens } from '../lib/themePalettes.ts';
import { THEME_IDS } from '../lib/appearancePrefs.ts';

const chatSource = readFileSync(new URL('../app/community-chat.tsx', import.meta.url), 'utf8');
const staffAdminSource = readFileSync(new URL('../components/profile/AdminStaffRoleAppearance.tsx', import.meta.url), 'utf8');
const themeSource = readFileSync(new URL('../hooks/useTheme.ts', import.meta.url), 'utf8');
const themeIds = [...THEME_IDS];
const require = createRequire(import.meta.url);
const ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const staffNameColors = ['#F6C453', '#B391FF', '#FF7474', '#49D8F0', '#48D8B5', '#FF83C6', '#A1A1AA'];
const staffBubbleColors = ['#FFC94A', '#7937C6', '#C4A3FF', '#80223D', '#F06FAF', '#4F90FF',
  '#55D8CF', '#B6E5FF', '#30124F', '#16151A'];

test('staff and guest names remain readable on every app theme card', () => {
  for (const themeId of themeIds) {
    const card = getThemeTokens(themeId).magazine.card;
    const theme = getThemeTokens(themeId);
    assert.ok(contrastRatio(theme.magazine.text, card) >= 4.5, `${themeId}: message text is readable on cards`);
    assert.ok(contrastRatio(theme.magazine.muted, card) >= 4.5, `${themeId}: reply and time text is readable on cards`);
    assert.ok(contrastRatio(theme.social.bubbleMineText, theme.social.bubbleMine) >= 4.5,
      `${themeId}: own messages are readable on their bubbles`);
    for (const preferred of staffNameColors) {
      const actual = readableForeground(preferred, card, theme.magazine.text);
      assert.ok(contrastRatio(actual, card) >= 4.5, `${themeId}: ${preferred} is readable on ${card}`);
    }
  }
});

test('photo and personal backgrounds stay behind opaque message, quote and reaction surfaces', () => {
  assert.match(chatSource, /<SharedBackground id=\{selectedRoomColorOption \? null : roomBackgroundUpload\}/);
  assert.match(chatSource, /styles\.backdropWash,\s*\{ backgroundColor: bubbleColor/);
  assert.match(chatSource, /styles\.metaLine,\s*\{ backgroundColor: P\.card/);
  assert.match(chatSource, /styles\.replyPreview,\s*\{ backgroundColor: P\.card/);
  assert.match(chatSource, /styles\.bubble,\s*\{ backgroundColor: messageBubbleColor \?\? \(mine \? t\.social\.bubbleMine : P\.card\)/);
  assert.match(chatSource, /styles\.interactionChip,\s*\{ backgroundColor: P\.card/);
});

test('legacy staff message text always receives 4.5:1 contrast on its bubble', () => {
  for (const bubble of staffBubbleColors) {
    for (const preferred of [...staffBubbleColors, '#FFFFFF', '#000000', '#A1A1AA']) {
      const actual = readableForeground(preferred, bubble, '#2B211B');
      assert.ok(contrastRatio(actual, bubble) >= 4.5, `${preferred} is readable on ${bubble}`);
    }
  }
});

test('all six role badges preserve their colors and repair unreadable text', () => {
  const roles = Object.entries(STAFF_ROLE_APPEARANCE);
  assert.deepEqual(roles.map(([role]) => role), ['superadmin', 'management', 'admin', 'operator', 'master', 'vip']);

  for (const [role, colors] of roles) {
    assert.equal(autoCorrectStaffBadgeTextColor(colors.badgeTextColor, colors.color), colors.badgeTextColor,
      `${role}: an accessible existing text color should be preserved`);
    assert.equal(autoCorrectStaffBadgeTextColor('#F', colors.color), '#F',
      `${role}: allow an incomplete color to finish typing before correction`);
    const corrected = autoCorrectStaffBadgeTextColor(colors.color, colors.color);
    assert.ok(['#000000', '#FFFFFF'].includes(corrected), `${role}: correction should choose black or white`);
    assert.ok(contrastRatio(corrected, colors.color) >= 4.5, `${role}: corrected badge must meet 4.5:1`);
    assert.equal(colors.color, STAFF_ROLE_APPEARANCE[role].color, `${role}: preserve the current background`);
  }
});

test('mobile management corrects contrast before saving a complete role set', () => {
  assert.match(staffAdminSource, /normalizeRoleBadgeColors\(settings\.data\.items\)/);
  assert.match(staffAdminSource, /autoCorrectStaffBadgeTextColor\(updated\.badgeTextColor, updated\.color\)/);
  assert.match(staffAdminSource, /!hasCompleteRoleSet \|\| hasLowContrast \|\| hasInvalidColor/);
  assert.match(staffAdminSource, /testID="admin-staff-role-colors-contrast"/);
  assert.match(staffAdminSource, /text="Rozet yazısı ile kademe rengi arasında en az 4,5:1 kontrast olmalı\."/);
  assert.match(staffAdminSource, /disabled=\{!changed \|\| !hasCompleteRoleSet \|\| hasInvalidColor \|\| hasLowContrast\}/);
});

test('mobile role chat and profile previews use each of the seven active theme palettes', () => {
  assert.deepEqual(themeIds, ['classic', 'lava', 'matSiyah', 'koyuLila', 'acikBordo', 'natural', 'kirikBeyaz']);
  assert.match(staffAdminSource, /const \{ magazine: P \} = useTheme\(\)/);
  assert.match(staffAdminSource, /staff-role-chat-preview-\$\{item\.role\}/);
  assert.match(staffAdminSource, /staff-role-profile-preview-\$\{item\.role\}/);
  assert.match(staffAdminSource, /backgroundColor: P\.card/);
  assert.match(staffAdminSource, /borderColor: P\.border/);
  assert.match(staffAdminSource, /backgroundColor: P\.input/);
  assert.match(staffAdminSource, /color: P\.muted/);
  assert.equal((staffAdminSource.match(/backgroundColor: P\.card/g) ?? []).length, 4,
    'both preview cards and their inner surfaces use the active card surface');

  for (const themeId of themeIds) {
    const { magazine } = getThemeTokens(themeId);
    for (const [role, colors] of Object.entries(STAFF_ROLE_APPEARANCE)) {
      const nameColor = readableForeground(colors.color, magazine.card, magazine.text);
      assert.ok(contrastRatio(nameColor, magazine.card) >= 4.5,
        `${themeId}/${role}: preview name remains readable on its card surface`);
      assert.ok(contrastRatio(colors.badgeTextColor, colors.color) >= 4.5,
        `${themeId}/${role}: role label remains readable on its badge`);
    }
  }
});

test('changing themes rerenders role previews without rehydrating or discarding unsaved colors', () => {
  const hydrateEffect = staffAdminSource.match(
    /useEffect\(\(\) => \{[\s\S]*?setDraft\(normalized\);[\s\S]*?\}, \[settings\.data\?\.items\]\);/,
  );
  assert.ok(hydrateEffect, 'saved server colors hydrate the draft only when settings data changes');
  assert.doesNotMatch(hydrateEffect[0], /theme|palette|P\./i);
  assert.match(staffAdminSource, /setDraft\(\(items\) => items\.map\(\(item\) =>/);
  assert.match(themeSource, /const theme = appearance\?\.theme \?\? 'classic'/);
  assert.match(themeSource, /const tokens = getThemeTokens\(theme, mode\)/);
  assert.match(themeSource, /return appearance\?\.colors \? applyThemeColors\(tokens, appearance\.colors\) : tokens/);
  assert.match(staffAdminSource, /setDraft\(saved\.items\)/);
});

function makeRoleAppearanceFixture({ preserveUnsafeBadgeText = false } = {}) {
  const state = {
    serverItems: Object.entries(STAFF_ROLE_APPEARANCE).map(([role, appearance]) => ({ role, ...appearance })),
    getRequests: [],
    saveRequests: [],
    invalidations: [],
  };
  if (preserveUnsafeBadgeText) {
    const vip = state.serverItems.find(item => item.role === 'vip');
    vip.badgeTextColor = vip.color;
  }
  const host = name => function Host({ children, ...props }) {
    return React.createElement(name, props, children);
  };
  const palette = getThemeTokens('classic').magazine;
  const queryClient = {
    setQueryData(key, value) { state.cached = { key, value }; },
    async invalidateQueries(options) { state.invalidations.push(options); },
  };
  const mocks = {
    react: React,
    'react-native': { View: host('View') },
    '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
    '@/components/locale/LocalizedTextInput': { LocalizedTextInput: host('TextInput') },
    '@tanstack/react-query': { useQueryClient: () => queryClient },
    '@workspace/api-client-react': {
      getGetAdminCommunityChatStaffRolesQueryKey: () => ['admin', 'community-chat', 'staff-roles'],
      useGetAdminCommunityChatStaffRoles: options => {
        state.getRequests.push(options.request);
        return { data: { items: state.serverItems }, isLoading: false, isError: false };
      },
      useUpdateAdminCommunityChatStaffRoles: options => {
        state.updateRequest = options.request;
        return {
          isPending: false,
          async mutateAsync({ data }) {
            state.saveRequests.push(data);
            const labels = new Map(state.serverItems.map(item => [item.role, item.label]));
            state.serverItems = data.items.map(item => ({
              label: labels.get(item.role),
              ...item,
            }));
            return { items: state.serverItems.map(item => ({ ...item })) };
          },
        };
      },
    },
    '@/hooks/useTheme': { useTheme: () => ({ magazine: palette }) },
    '@/lib/community-chat-contrast': {
      autoCorrectStaffBadgeTextColor: preserveUnsafeBadgeText
        ? preferred => preferred
        : autoCorrectStaffBadgeTextColor,
      readableForeground,
    },
    '@/components/profile/hooks': {
      actorRequest: userId => ({ headers: userId ? { 'X-Afilli-Actor': userId } : {} }),
      scoped: (key, userId) => [...key, { as: userId }],
    },
    '@/components/bulletins/common': { apiError: (_error, fallback) => fallback },
    '@/components/profile/kit': {
      FoilButton: ({ label, testID, disabled, onPress, busy }) => React.createElement('Pressable', {
        accessibilityRole: 'button',
        accessibilityState: { disabled: !!disabled || !!busy, busy: !!busy },
        testID,
        disabled: disabled || busy,
        onPress,
      }, label),
      Notice: ({ text, testID }) => React.createElement('Text', { testID }, text),
      SectionLabel: host('Text'),
      StateCard: host('StateCard'),
      useKitStyles: () => ({ card: {}, label: {}, input: {} }),
    },
  };
  const compiled = ts.transpileModule(staffAdminSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const componentModule = { exports: {} };
  vm.runInNewContext(compiled, {
    module: componentModule,
    exports: componentModule.exports,
    React,
    require(name) {
      assert.ok(Object.hasOwn(mocks, name), `Unexpected staff appearance import: ${name}`);
      return mocks[name];
    },
  }, { filename: 'components/profile/AdminStaffRoleAppearance.tsx' });
  return { Component: componentModule.exports.AdminStaffRoleAppearance, state };
}

const rendererNode = (renderer, testID) => renderer.root.findAll(node => node.props.testID === testID)[0];
const styleObject = style => Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style ?? {};
const settle = () => new Promise(resolve => setImmediate(resolve));

async function mountRoleAppearance(fixture) {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(fixture.Component, { userId: 'fixture-admin' }));
    await settle();
  });
  return renderer;
}

test('signed-in Android role previews update immediately, save, and reload server colors', async () => {
  const fixture = makeRoleAppearanceFixture();
  let renderer = await mountRoleAppearance(fixture);
  try {
    assert.deepEqual(fixture.state.getRequests[0], { headers: { 'X-Afilli-Actor': 'fixture-admin' } },
      'The editor loads role colors with the signed-in administrator identity.');
    assert.deepEqual(fixture.state.updateRequest, { headers: { 'X-Afilli-Actor': 'fixture-admin' } },
      'The editor saves role colors with the same administrator identity.');
    assert.equal(rendererNode(renderer, 'button-save-staff-role-colors').props.disabled, true,
      'The save action stays disabled until a color changes.');

    const vipRow = rendererNode(renderer, 'staff-role-color-vip');
    const nameInput = vipRow.findAllByType('TextInput')
      .find(input => input.props.accessibilityLabel === 'VIP kullanıcı adı rengi');
    assert.ok(nameInput, 'The signed-in administrator can edit the VIP name color.');
    await act(async () => {
      nameInput.props.onChangeText('#123456');
      await settle();
    });

    const chatPreview = rendererNode(renderer, 'staff-role-chat-preview-vip');
    const profilePreview = rendererNode(renderer, 'staff-role-profile-preview-vip');
    for (const preview of [chatPreview, profilePreview]) {
      const name = preview.findAll(node => node.type === 'Text' && node.children.includes('Afilli Okuru'))[0];
      assert.equal(styleObject(name.props.style).color, '#123456',
        'Both Android examples immediately show the edited account-name color.');
      const badge = preview.findAll(node => node.type === 'Text'
        && styleObject(node.props.style).backgroundColor === '#123456')[0];
      assert.ok(badge, 'Both Android examples immediately show the edited role badge background.');
      assert.ok(contrastRatio(styleObject(badge.props.style).color, '#123456') >= 4.5,
        'The live badge text remains readable on its updated background.');
    }
    assert.equal(rendererNode(renderer, 'button-save-staff-role-colors').props.disabled, false,
      'The save action becomes available for a valid changed role color.');

    await act(async () => {
      rendererNode(renderer, 'button-save-staff-role-colors').props.onPress();
      await settle();
      await settle();
    });
    assert.equal(fixture.state.saveRequests.length, 1, 'The changed role set is sent to the save mutation.');
    const savedVip = fixture.state.serverItems.find(item => item.role === 'vip');
    assert.equal(savedVip.color, '#123456', 'The server fixture stores the submitted name color.');
    assert.ok(contrastRatio(savedVip.badgeTextColor, savedVip.color) >= 4.5,
      'The saved role badge keeps valid contrast.');
    assert.ok(fixture.state.invalidations.some(item => item.queryKey[0] === 'admin'),
      'The signed-in role query is refreshed after saving.');

    await act(async () => renderer.unmount());
    renderer = await mountRoleAppearance(fixture);
    const reopenedVip = rendererNode(renderer, 'staff-role-color-vip');
    const reopenedInput = reopenedVip.findAllByType('TextInput')
      .find(input => input.props.accessibilityLabel === 'VIP kullanıcı adı rengi');
    assert.equal(reopenedInput.props.value, '#123456',
      'Reopening the Android editor starts from the server-backed color.');
    assert.equal(rendererNode(renderer, 'button-save-staff-role-colors').props.disabled, true,
      'The reopened editor recognizes the persisted settings as unchanged.');
    for (const testID of ['staff-role-chat-preview-vip', 'staff-role-profile-preview-vip']) {
      const name = rendererNode(renderer, testID)
        .findAll(node => node.type === 'Text' && node.children.includes('Afilli Okuru'))[0];
      assert.equal(styleObject(name.props.style).color, '#123456',
        'Both reopened Android examples use the server-backed color.');
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Android role contrast warning blocks an unsafe save', async () => {
  const fixture = makeRoleAppearanceFixture({ preserveUnsafeBadgeText: true });
  const renderer = await mountRoleAppearance(fixture);
  try {
    const warning = rendererNode(renderer, 'admin-staff-role-colors-contrast');
    assert.ok(warning, 'The administrator sees the 4.5:1 warning for an unsafe role color.');
    const textContent = node => node.children.map(child => typeof child === 'string' ? child : textContent(child)).join('');
    assert.match(textContent(warning), /en az 4,5:1 kontrast olmalı/);
    const saveButton = rendererNode(renderer, 'button-save-staff-role-colors');
    assert.equal(saveButton.props.disabled, true, 'The unsafe role-color set cannot be saved.');
    await act(async () => {
      saveButton.props.onPress();
      await settle();
    });
    assert.equal(fixture.state.saveRequests.length, 0, 'The UI guard never sends the unsafe role set.');
    assert.ok(rendererNode(renderer, 'admin-staff-role-colors-error'),
      'The save handler also reports the contrast requirement if called directly.');
  } finally {
    await act(async () => renderer.unmount());
  }
});
