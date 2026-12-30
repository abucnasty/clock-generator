import { useCallback, useEffect, useMemo, useState } from 'react';
import { DEFAULT_LOOK, type PictureLook } from '@/utils/layoutLook';
import type { EditorLayer, RateView } from '../editorPart';
import { readPictureChoices, writePictureChoices, type ChoiceStorage } from './pictureChoices';

/** What the picture shows and whether rates are the most or those at the setpoint. The browser keeps it. */
export function usePictureChoices(storage: ChoiceStorage, layers: readonly EditorLayer[]) {
    const [choices, setChoices] = useState(() => readPictureChoices(storage));
    const { look, rate_view, layers: switched } = choices;
    useEffect(() => writePictureChoices(storage, choices), [storage, choices]);
    const setLook = useCallback((look: PictureLook) => setChoices(all => ({ ...all, look })), []);
    const setRateView = useCallback((rate_view: RateView) => setChoices(all => ({ ...all, rate_view })), []);
    const layers_on = useMemo(() => new Set(layers.filter(layer => layer.label === undefined || (switched[layer.key] ?? !layer.hidden_at_first)).map(layer => layer.key)), [layers, switched]);
    const toggleLayer = useCallback((key: string) => setChoices(all => ({ ...all,
        layers: { ...all.layers, [key]: !(all.layers[key] ?? !layers.find(layer => layer.key === key)?.hidden_at_first) } })), [layers]);
    /** Every layer as it is at first. The choice of the rates is no layer and stays. */
    const resetLayers = useCallback(() => setChoices(all => ({ ...all, look: DEFAULT_LOOK, layers: {} })), []);
    return { look, setLook, rate_view, setRateView, layers_on, toggleLayer, resetLayers };
}
