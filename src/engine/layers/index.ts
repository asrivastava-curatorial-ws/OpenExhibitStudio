import type { Layer } from '../../shared/model';
import type { Host, LayerView } from './base';
import { TextLayer, ShapeLayer, ButtonLayer, ImageLayer, GalleryLayer, QrLayer, ClockLayer, GaugeLayer, ChartLayer } from './basic';
import { VideoLayer, AudioLayer, CameraLayer } from './media';
import { SliderLayer, ToggleLayer, InputLayer, DrawingLayer } from './controls';
import { ModelLayer, GlobeLayer, SolarLayer, ParticlesLayer, FractalLayer } from './science';
import { AudienceLayer, BoothLayer, WebLayer, PluginLayer } from './live';

const VIEWS: Record<string, new (layer: Layer, host: Host) => LayerView> = {
  text: TextLayer, shape: ShapeLayer, button: ButtonLayer, image: ImageLayer, gallery: GalleryLayer, qr: QrLayer, clock: ClockLayer,
  gauge: GaugeLayer, chart: ChartLayer, video: VideoLayer, audio: AudioLayer, camera: CameraLayer, slider: SliderLayer,
  toggle: ToggleLayer, input: InputLayer, drawing: DrawingLayer, model: ModelLayer, globe: GlobeLayer, solar: SolarLayer,
  particles: ParticlesLayer, fractal: FractalLayer, audience: AudienceLayer, booth: BoothLayer, web: WebLayer, plugin: PluginLayer,
};

export function createLayerView(layer: Layer, host: Host): LayerView {
  const View = VIEWS[layer.type] ?? TextLayer;
  return new View(layer, host);
}

export type { LayerView, Host, Frame, PointerEv, TextTarget } from './base';
