/**
 * OnboardingSurvey.tsx
 *
 * First-run onboarding survey — an in-block overlay shown over the map the
 * first time a fresh install views or creates a Windrose map. Four broad
 * questions plus a review step preset from the answers; skippable at any
 * point (skip = everything enabled).
 *
 * Completion writes the full feature record + onboardingState 'done' via the
 * plugin ref; the resulting windrose-settings-changed event dismisses every
 * mounted instance (DungeonMapTracker re-reads onboardingState).
 */

import type { VNode } from 'preact';
import type { WindroseFeature } from '#types/settings/settings.types';

import { useCallback, useEffect, useState } from 'preact/hooks';
import { useApp } from '../../context/AppContext';
import { FEATURE_DEFINITIONS } from '../../core/featureFlags';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';
import {
  ONBOARDING_QUESTIONS,
  allFeaturesEnabled,
  mapAnswersToFeatures,
} from './onboardingQuestions';
import type { OnboardingAnswers } from './onboardingQuestions';
import { joinSurveyLatch, leaveSurveyLatch, ownsSurveyLatch } from './onboardingSurveyLatch';

const REVIEW_STEP = ONBOARDING_QUESTIONS.length;
const STEP_COUNT = ONBOARDING_QUESTIONS.length + 1;

interface PluginWithSettings {
  settings: {
    features?: Partial<Record<WindroseFeature, boolean>>;
    onboardingState?: string;
  };
  saveSettings(): Promise<void>;
}

const OnboardingSurvey = (): VNode | null => {
  const app = useApp();
  // Identity for the survey latch (one survey at a time, on a visible map).
  const [token] = useState(() => ({}));
  const [claimed, setClaimed] = useState(false);
  // The map container this survey overlays; its size tells whether it is shown.
  const [host, setHost] = useState<HTMLElement | null>(null);
  const hostRef = useCallback((el: HTMLElement | null) => {
    if (el?.parentElement != null) setHost(el.parentElement);
  }, []);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<OnboardingAnswers>({});
  // Seeded from the mapping when the review step is entered; reseeded only
  // when the answers changed since (Back then Continue keeps the user's edits).
  const [reviewFlags, setReviewFlags] = useState<Record<WindroseFeature, boolean> | null>(null);
  const [reviewSeed, setReviewSeed] = useState<OnboardingAnswers | null>(null);
  const [closing, setClosing] = useState(false);

  // Join the latch only while the map is visible: Obsidian keeps a hidden
  // (zero-size) Live Preview copy of the note mounted in Reading view.
  useEffect(() => {
    if (host == null) return undefined;
    const notify = (): void => setClaimed(ownsSurveyLatch(token));
    const update = (): void => {
      if (host.getClientRects().length > 0 && host.offsetWidth > 0) joinSurveyLatch(token, notify);
      else leaveSurveyLatch(token);
      notify();
    };
    const observer = new ResizeObserver(update);
    observer.observe(host);
    update();
    return () => {
      observer.disconnect();
      leaveSurveyLatch(token);
    };
  }, [host, token]);

  if (!claimed) return <div ref={hostRef} className="windrose-onb-anchor" />;

  const finish = (features: Record<WindroseFeature, boolean>): void => {
    if (closing) return;
    setClosing(true);
    // Let the fade-out play before the settings event unmounts us.
    window.setTimeout(() => {
      try {
        const plugin = app.plugins.plugins['windrose-md'] as unknown as PluginWithSettings | undefined;
        if (plugin != null) {
          plugin.settings.features = features;
          plugin.settings.onboardingState = 'done';
          void plugin.saveSettings();
        }
      } catch { /* plugin unavailable — overlay stays; nothing lost */ }
    }, 260);
  };

  const handleSkip = (): void => finish(allFeaturesEnabled());

  const handleFinish = (): void => finish(reviewFlags ?? mapAnswersToFeatures(answers));

  const goNext = (): void => {
    if (step === REVIEW_STEP - 1 && reviewSeed !== answers) {
      // Entering review: preset from the answers; user tweaks from there.
      setReviewFlags(mapAnswersToFeatures(answers));
      setReviewSeed(answers);
    }
    setStep(s => Math.min(s + 1, REVIEW_STEP));
  };

  const goBack = (): void => setStep(s => Math.max(s - 1, 0));

  const toggleOption = (questionId: string, optionId: string, multi: boolean): void => {
    setAnswers(prev => {
      const current = prev[questionId] ?? [];
      const selected = current.includes(optionId);
      let next: string[];
      if (multi) {
        next = selected ? current.filter(id => id !== optionId) : [...current, optionId];
      } else {
        next = selected ? [] : [optionId];
      }
      return { ...prev, [questionId]: next };
    });
  };

  // A question left blank is passed, not answered: no check mark for it.
  const isAnswered = (i: number): boolean => {
    const q = ONBOARDING_QUESTIONS[i];
    return q == null || (answers[q.id]?.length ?? 0) > 0;
  };

  const renderStepper = (): VNode => (
    <div className="windrose-onb-steps">
      {Array.from({ length: STEP_COUNT }, (_, i) => (
        <>
          <div className={`windrose-onb-step${i === step ? ' on' : ''}${i < step ? ' done' : ''}`}>
            <span className="windrose-onb-num">{i < step && isAnswered(i) ? '✓' : i + 1}</span>
          </div>
          {i < STEP_COUNT - 1 && <div className="windrose-onb-sep" />}
        </>
      ))}
    </div>
  );

  const renderQuestion = (): VNode => {
    const q = ONBOARDING_QUESTIONS[step];
    const selected = answers[q.id] ?? [];
    return (
      <div className="windrose-onb-body">
        <div className="windrose-onb-prompt">{q.prompt}</div>
        {q.multi === true && <div className="windrose-onb-hint">Your answers decide which tools are shown. Select one or both here. If you select neither, both stay on.</div>}
        <div className="windrose-onb-options">
          {q.options.map(opt => (
            <button
              key={opt.id}
              className={`windrose-onb-option${selected.includes(opt.id) ? ' selected' : ''}`}
              onClick={() => toggleOption(q.id, opt.id, q.multi === true)}
            >
              <div className="windrose-onb-option-label">{opt.label}</div>
              <div className="windrose-onb-option-desc">{opt.desc}</div>
            </button>
          ))}
        </div>
      </div>
    );
  };

  const renderReview = (): VNode => {
    const flags = reviewFlags ?? allFeaturesEnabled();
    return (
      <div className="windrose-onb-body">
        <div className="windrose-onb-prompt">Review your features</div>
        <div className="windrose-onb-hint">
          Checked features are on. The tools for unchecked features are hidden. You can change this later in Settings → Windrose → Features.
        </div>
        <div className="windrose-onb-features">
          {FEATURE_DEFINITIONS.map(def => (
            <label key={def.id} className="windrose-onb-feature-row">
              <input
                type="checkbox"
                checked={flags[def.id]}
                onChange={() => setReviewFlags({ ...flags, [def.id]: !flags[def.id] })}
              />
              <div className="windrose-onb-feature-text">
                <span className="windrose-onb-feature-label">{def.label}</span>
                <span className="windrose-onb-feature-desc">{def.desc}</span>
              </div>
            </label>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div ref={hostRef} className={`windrose-onb-overlay${closing ? ' closing' : ''}`}>
      <div className="windrose-onb-card">
        <div className="windrose-onb-head">
          <div className="windrose-onb-title">
            <Icon icon="lucide-compass" size={18} />
            <span>Set up Windrose</span>
          </div>
          <button className="windrose-onb-skip" onClick={handleSkip} ref={tooltipRef('Skip and turn on every feature')}>
            Skip
          </button>
        </div>
        {renderStepper()}
        {step < REVIEW_STEP ? renderQuestion() : renderReview()}
        <div className="windrose-onb-foot">
          {step > 0 && (
            <button className="windrose-onb-btn" onClick={goBack}>Back</button>
          )}
          <div className="windrose-onb-foot-spacer" />
          {step < REVIEW_STEP ? (
            <button className="windrose-onb-btn mod-cta" onClick={goNext}>Continue</button>
          ) : (
            <button className="windrose-onb-btn mod-cta" onClick={handleFinish}>Start mapping</button>
          )}
        </div>
      </div>
    </div>
  );
};

export { OnboardingSurvey };
