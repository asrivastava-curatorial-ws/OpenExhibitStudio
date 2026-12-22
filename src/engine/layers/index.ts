import type { Layer } from '../../shared/model';
import { ScopeLayer } from './instruments';
import type { Host, LayerView } from './base';
import { TextLayer, ShapeLayer, ButtonLayer, ImageLayer, GalleryLayer, QrLayer, ClockLayer, GaugeLayer, ChartLayer } from './basic';
import { VideoLayer, AudioLayer, CameraLayer } from './media';
import { SliderLayer, ToggleLayer, InputLayer, DrawingLayer } from './controls';
import { ModelLayer, GlobeLayer, SolarLayer, ParticlesLayer, FractalLayer } from './science';
import { AudienceLayer, BoothLayer, WebLayer, PluginLayer } from './live';
import { MixerLayer, NodesLayer, StreamLayer } from './livelayers';
import { PlaylistLayer, BrowserLayer, TimelapseLayer, TimelineExplorerLayer, CompareLayer, CloudLayer, VotingLayer, InfoLayer, FeedLayer } from './museum';
import { SwfLayer, ShockwaveLayer } from './players';
import { AnimationLayer } from '../anim/layer';
import { SketchLayer } from '../sketch/layer';
import { HologramLayer } from '../holo/layer';
import { SandboxLayer } from '../sandbox/layer';
import { TourLayer } from '../tour/layer';
import { SkyLayer } from '../sky/layer';
import { DomeLayer } from '../sky/dome-layer';
import { MotionLayer } from '../motion/layer';
import { ArLayer } from '../ar/layer';
import { PassportLayer } from '../passport/layer';
import { StoryLayer } from '../story/layer';
import { SplatLayer } from '../splat/layer';
import { DesignLayer } from './design';
import { SimLayer } from './sim';
import { FloorPlanLayer } from './floorplan';
import { FilmLayer } from '../film';

const VIEWS: Record<string, new (layer: Layer, host: Host) => LayerView> = {
  text: TextLayer, shape: ShapeLayer, button: ButtonLayer, image: ImageLayer, gallery: GalleryLayer, qr: QrLayer, clock: ClockLayer,
  gauge: GaugeLayer, chart: ChartLayer, scope: ScopeLayer, video: VideoLayer, audio: AudioLayer, camera: CameraLayer, slider: SliderLayer,
  toggle: ToggleLayer, input: InputLayer, drawing: DrawingLayer, model: ModelLayer, globe: GlobeLayer, solar: SolarLayer,
  particles: ParticlesLayer, fractal: FractalLayer, audience: AudienceLayer, booth: BoothLayer, web: WebLayer, plugin: PluginLayer,
  mixer: MixerLayer, nodes: NodesLayer,
  playlist: PlaylistLayer, browser: BrowserLayer, timelapse: TimelapseLayer, 'timeline-explorer': TimelineExplorerLayer, compare: CompareLayer,
  cloud: CloudLayer, voting: VotingLayer, info: InfoLayer, feed: FeedLayer,
  animation: AnimationLayer, swf: SwfLayer, shockwave: ShockwaveLayer, stream: StreamLayer, sketch: SketchLayer, hologram: HologramLayer, sandbox: SandboxLayer, tour: TourLayer, sky: SkyLayer, dome: DomeLayer, motion: MotionLayer, ar: ArLayer, passport: PassportLayer, story: StoryLayer, splat: SplatLayer, sim: SimLayer, design: DesignLayer, floorplan: FloorPlanLayer, film: FilmLayer,
};

/** Other modules (animation players, museum apps, plug-ins) add layer types here. */
export function registerLayerView(type: string, view: new (layer: Layer, host: Host) => LayerView) {
  VIEWS[type] = view;
}

export function createLayerView(layer: Layer, host: Host): LayerView {
  const View = VIEWS[layer.type] ?? TextLayer;
  return new View(layer, host);
}

export type { LayerView, Host, Frame, PointerEv, TextTarget } from './base';
