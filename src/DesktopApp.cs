using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace AntigravityDesktopClient
{
    public sealed class ApiRequestException : Exception
    {
        public int StatusCode { get; private set; }
        public string ResponseBody { get; private set; }

        public ApiRequestException(string message, int statusCode, string responseBody, Exception inner = null)
            : base(message, inner)
        {
            StatusCode = statusCode;
            ResponseBody = responseBody;
        }
    }

    public class ModelPickerControl : Border
    {
        private TextBlock txtDisplay;
        private TextBlock arrow;
        private Popup popup;
        private Border popupBorder;
        private StackPanel popupList;
        public string SelectedModelId { get; private set; }
        public event Action<string> ModelSelected;

        private bool isDark = false;
        private System.Windows.Media.Color ColPrimary { get { return isDark ? System.Windows.Media.Color.FromRgb(56, 189, 248) : System.Windows.Media.Color.FromRgb(37, 99, 235); } }
        private System.Windows.Media.Color ColPrimaryLight { get { return isDark ? System.Windows.Media.Color.FromRgb(30, 58, 95) : System.Windows.Media.Color.FromRgb(239, 246, 255); } }
        private System.Windows.Media.Color ColBorder { get { return isDark ? System.Windows.Media.Color.FromRgb(45, 59, 83) : System.Windows.Media.Color.FromRgb(226, 232, 240); } }
        private System.Windows.Media.Color ColBg { get { return isDark ? System.Windows.Media.Color.FromRgb(21, 29, 46) : System.Windows.Media.Color.FromRgb(255, 255, 255); } }
        private System.Windows.Media.Color ColTextMain { get { return isDark ? System.Windows.Media.Color.FromRgb(248, 250, 252) : System.Windows.Media.Color.FromRgb(15, 23, 42); } }

        private List<KeyValuePair<string, string>> cachedModels = new List<KeyValuePair<string, string>>();
        private string cachedModelHash = "";

        public ModelPickerControl()
        {
            ApplyThemeStyles();
            System.Windows.Documents.TextElement.SetFontFamily(this, new System.Windows.Media.FontFamily("Microsoft YaHei UI"));
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.ClearType);
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            TextOptions.SetTextHintingMode(this, TextHintingMode.Fixed);
            RenderOptions.SetClearTypeHint(this, ClearTypeHint.Enabled);
            System.Windows.Documents.TextElement.SetFontSize(this, 12);

            Grid grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            txtDisplay = new TextBlock
            {
                Text = "Gemini 3.7 Flash",
                FontSize = 13,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(ColPrimary),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(txtDisplay, 0);
            grid.Children.Add(txtDisplay);

            arrow = new TextBlock
            {
                Text = "▾",
                FontSize = 14,
                Foreground = new SolidColorBrush(ColPrimary),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(8, 0, 0, 0)
            };
            Grid.SetColumn(arrow, 1);
            grid.Children.Add(arrow);

            Child = grid;

            popup = new Popup
            {
                PlacementTarget = this,
                Placement = PlacementMode.Bottom,
                StaysOpen = false,
                AllowsTransparency = false
            };

            popupBorder = new Border
            {
                Background = new SolidColorBrush(ColBg),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(0),
                Padding = new Thickness(6),
                Width = 270,
                Margin = new Thickness(0)
            };

            popupList = new StackPanel();
            popupBorder.Child = popupList;
            popup.Child = popupBorder;

            MouseLeftButtonUp += (s, e) =>
            {
                popup.IsOpen = !popup.IsOpen;
            };
        }

        public void SetTheme(bool darkMode)
        {
            isDark = darkMode;
            ApplyThemeStyles();
            cachedModelHash = "";
            if (cachedModels.Count > 0) SetModels(cachedModels, SelectedModelId);
        }

        public void ApplyThemeStyles()
        {
            Background = new SolidColorBrush(ColBg);
            BorderBrush = new SolidColorBrush(ColPrimary);
            BorderThickness = new Thickness(1.5);
            CornerRadius = new CornerRadius(8);
            Padding = new Thickness(14, 8, 14, 8);
            Cursor = Cursors.Hand;
            Width = 270;

            if (txtDisplay != null) txtDisplay.Foreground = new SolidColorBrush(ColPrimary);
            if (arrow != null) arrow.Foreground = new SolidColorBrush(ColPrimary);
            if (popupBorder != null)
            {
                popupBorder.Background = new SolidColorBrush(ColBg);
                popupBorder.BorderBrush = new SolidColorBrush(ColBorder);
            }
        }

        public void SetModels(List<KeyValuePair<string, string>> models, string currentId)
        {
            SelectedModelId = currentId;
            string newHash = currentId + ":" + models.Count;
            if (newHash == cachedModelHash && popupList.Children.Count > 0)
            {
                foreach (var item in models)
                {
                    if (item.Key == currentId)
                    {
                        txtDisplay.Text = item.Value;
                        break;
                    }
                }
                return;
            }

            cachedModels = models;
            cachedModelHash = newHash;
            popupList.Children.Clear();

            foreach (var item in models)
            {
                string id = item.Key;
                string name = item.Value;
                bool isSelected = (id == currentId);

                if (isSelected) txtDisplay.Text = name;

                Border itemBorder = new Border
                {
                    Background = isSelected ? new SolidColorBrush(ColPrimaryLight) : System.Windows.Media.Brushes.Transparent,
                    CornerRadius = new CornerRadius(6),
                    Padding = new Thickness(10, 8, 10, 8),
                    Margin = new Thickness(0, 1, 0, 1),
                    Cursor = Cursors.Hand
                };

                Grid itemGrid = new Grid();
                itemGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                itemGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                TextBlock txtName = new TextBlock
                {
                    Text = name,
                    FontSize = 12.5,
                    FontWeight = isSelected ? FontWeights.Bold : FontWeights.Normal,
                    Foreground = isSelected ? new SolidColorBrush(ColPrimary) : new SolidColorBrush(ColTextMain)
                };
                Grid.SetColumn(txtName, 0);
                itemGrid.Children.Add(txtName);

                if (isSelected)
                {
                    TextBlock txtCheck = new TextBlock
                    {
                        Text = "✓",
                        FontSize = 13,
                        FontWeight = FontWeights.Bold,
                        Foreground = new SolidColorBrush(ColPrimary)
                    };
                    Grid.SetColumn(txtCheck, 1);
                    itemGrid.Children.Add(txtCheck);
                }

                itemBorder.Child = itemGrid;

                itemBorder.MouseEnter += (s, e) =>
                {
                    itemBorder.Background = new SolidColorBrush(ColPrimaryLight);
                };
                itemBorder.MouseLeave += (s, e) =>
                {
                    itemBorder.Background = (id == SelectedModelId) ? new SolidColorBrush(ColPrimaryLight) : System.Windows.Media.Brushes.Transparent;
                };

                itemBorder.MouseLeftButtonUp += (s, e) =>
                {
                    SelectedModelId = id;
                    txtDisplay.Text = name;
                    popup.IsOpen = false;
                    cachedModelHash = "";
                    if (ModelSelected != null) ModelSelected(id);
                    SetModels(cachedModels, id);
                };

                popupList.Children.Add(itemBorder);
            }
        }
    }

    public class FloatingHudWindow : Window
    {
        private Border pillBorder;
        private Canvas circleCanvas;
        private System.Windows.Shapes.Ellipse quotaTrack;
        private System.Windows.Shapes.Path pathQuotaArc;
        private TextBlock txtQuotaPercent;
        private bool isDragging = false;
        private bool dragMoved = false;
        private System.Windows.Point dragStartPoint;
        private bool isRefreshing = false;
        private bool isDarkTheme = false;
        private int lastQuota5h = -1;
        private System.Windows.Controls.MenuItem miModelsSubmenu;

        public Action OpenMainWindowAction;
        public Action OpenSettingsAction;
        public Action CloseHudAction;
        public Action RefreshQuotaAction;
        public Action<string> SelectModelAction;
        public Action<double, double> PositionChangedAction;

        public FloatingHudWindow()
        {
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = System.Windows.Media.Brushes.Transparent;
            Topmost = true;
            ShowInTaskbar = false;
            ResizeMode = ResizeMode.NoResize;
            Width = 54;
            Height = 44;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.ClearType);
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            FontFamily = new System.Windows.Media.FontFamily("Microsoft YaHei UI");
            TextOptions.SetTextHintingMode(this, TextHintingMode.Fixed);
            RenderOptions.SetClearTypeHint(this, ClearTypeHint.Enabled);

            pillBorder = new Border
            {
                BorderThickness = new Thickness(1.2),
                CornerRadius = new CornerRadius(22),
                Padding = new Thickness(4, 0, 4, 0),
                Cursor = Cursors.Hand,
                ToolTip = "左键刷新当前账号的 5 小时额度；按住拖动可移动悬浮窗"
            };

            Grid mainGrid = new Grid();
            mainGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(46) });

            // 1. Single 5-Hour Quota Circular Ring (Left)
            circleCanvas = new Canvas
            {
                Width = 42,
                Height = 42,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                ToolTip = "当前生效账号的 5 小时短期可用额度百分比"
            };

            quotaTrack = new System.Windows.Shapes.Ellipse
            {
                Width = 36,
                Height = 36,
                StrokeThickness = 2.2
            };
            Canvas.SetLeft(quotaTrack, 3);
            Canvas.SetTop(quotaTrack, 3);
            circleCanvas.Children.Add(quotaTrack);

            pathQuotaArc = new System.Windows.Shapes.Path
            {
                StrokeThickness = 2.5,
                StrokeLineJoin = PenLineJoin.Round,
                StrokeStartLineCap = PenLineCap.Round,
                StrokeEndLineCap = PenLineCap.Round
            };
            circleCanvas.Children.Add(pathQuotaArc);

            txtQuotaPercent = new TextBlock
            {
                Text = "--%",
                FontSize = 10.5,
                FontWeight = FontWeights.Bold,
                Width = 42,
                TextAlignment = TextAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            Canvas.SetLeft(txtQuotaPercent, 0);
            Canvas.SetTop(txtQuotaPercent, 13.5);
            circleCanvas.Children.Add(txtQuotaPercent);

            Grid.SetColumn(circleCanvas, 0);
            mainGrid.Children.Add(circleCanvas);

            pillBorder.Child = mainGrid;
            Content = pillBorder;

            ApplyTheme(false);

            // Events
            MouseLeftButtonDown += (s, e) =>
            {
                if (e.ButtonState == MouseButtonState.Pressed && e.ClickCount == 1)
                {
                    isDragging = true;
                    dragMoved = false;
                    dragStartPoint = e.GetPosition(this);
                    BeginAnimation(Window.LeftProperty, null);
                    BeginAnimation(Window.OpacityProperty, null);
                    Opacity = 1.0;
                    CaptureMouse();
                    e.Handled = true;
                }
            };

            MouseMove += (s, e) =>
            {
                if (!isDragging || e.LeftButton != MouseButtonState.Pressed) return;
                System.Windows.Point current = e.GetPosition(this);
                double dx = current.X - dragStartPoint.X;
                double dy = current.Y - dragStartPoint.Y;
                if (Math.Abs(dx) > 0.5 || Math.Abs(dy) > 0.5)
                {
                    dragMoved = true;
                    Left += dx;
                    Top += dy;
                }
            };

            MouseLeftButtonUp += (s, e) =>
            {
                if (!isDragging) return;
                ReleaseMouseCapture();
                isDragging = false;
                CheckDocking();
                if (PositionChangedAction != null) PositionChangedAction(Left, Top);
                if (!dragMoved && !isRefreshing && RefreshQuotaAction != null) RefreshQuotaAction();
                e.Handled = true;
            };

            MouseDoubleClick += (s, e) =>
            {
                if (OpenMainWindowAction != null) OpenMainWindowAction();
            };

            // Context Menu
            System.Windows.Controls.ContextMenu cm = new System.Windows.Controls.ContextMenu();
            System.Windows.Controls.MenuItem miOpen = new System.Windows.Controls.MenuItem { Header = "🌟 打开主界面" };
            miOpen.Click += (s, e) => { if (OpenMainWindowAction != null) OpenMainWindowAction(); };
            cm.Items.Add(miOpen);

            miModelsSubmenu = new System.Windows.Controls.MenuItem { Header = "🤖 快速切换模型" };
            cm.Items.Add(miModelsSubmenu);

            System.Windows.Controls.MenuItem miSet = new System.Windows.Controls.MenuItem { Header = "⚙️ 偏好设置" };
            miSet.Click += (s, e) => { if (OpenSettingsAction != null) OpenSettingsAction(); };
            cm.Items.Add(miSet);

            cm.Items.Add(new System.Windows.Controls.Separator());

            System.Windows.Controls.MenuItem miClose = new System.Windows.Controls.MenuItem { Header = "✕ 关闭悬浮窗" };
            miClose.Click += (s, e) => { if (CloseHudAction != null) CloseHudAction(); };
            cm.Items.Add(miClose);

            ContextMenu = cm;
        }

        public void UpdateModelsMenu(List<KeyValuePair<string, string>> models, string currentModel)
        {
            Dispatcher.Invoke((Action)delegate
            {
                if (miModelsSubmenu == null) return;
                miModelsSubmenu.Items.Clear();
                if (models == null || models.Count == 0)
                {
                    miModelsSubmenu.Items.Add(new System.Windows.Controls.MenuItem { Header = "（暂无可切模型）", IsEnabled = false });
                    return;
                }
                foreach (var kvp in models)
                {
                    string mId = kvp.Key;
                    string mName = kvp.Value;
                    bool isSel = string.Equals(mId, currentModel, StringComparison.OrdinalIgnoreCase);
                    var item = new System.Windows.Controls.MenuItem
                    {
                        Header = (isSel ? "✓  " : "    ") + mName,
                        FontWeight = isSel ? FontWeights.Bold : FontWeights.Normal,
                        Tag = mId
                    };
                    item.Click += (s, e) =>
                    {
                        if (SelectModelAction != null) SelectModelAction(mId);
                    };
                    miModelsSubmenu.Items.Add(item);
                }
            });
        }

        private Geometry CreateArcGeometry(double centerX, double centerY, double radius, double startAngle, double endAngle)
        {
            if (endAngle <= startAngle) return new PathGeometry();
            double startRad = (startAngle - 90) * Math.PI / 180.0;
            double endRad = (endAngle - 90) * Math.PI / 180.0;

            System.Windows.Point startPoint = new System.Windows.Point(centerX + radius * Math.Cos(startRad), centerY + radius * Math.Sin(startRad));
            System.Windows.Point endPoint = new System.Windows.Point(centerX + radius * Math.Cos(endRad), centerY + radius * Math.Sin(endRad));

            bool isLargeArc = (endAngle - startAngle) > 180.0;

            PathFigure figure = new PathFigure { StartPoint = startPoint, IsClosed = false };
            figure.Segments.Add(new ArcSegment(endPoint, new System.Windows.Size(radius, radius), 0, isLargeArc, SweepDirection.Clockwise, true));

            PathGeometry geometry = new PathGeometry();
            geometry.Figures.Add(figure);
            return geometry;
        }

        public void ApplyTheme(bool isDark)
        {
            this.isDarkTheme = isDark;
            Dispatcher.Invoke((Action)delegate
            {
                Foreground = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(248, 250, 252) : System.Windows.Media.Color.FromRgb(15, 23, 42));
                if (pillBorder != null)
                {
                    if (isDark)
                    {
                        pillBorder.Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(235, 15, 23, 42));
                        pillBorder.BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(190, 56, 189, 248));
                        pillBorder.Effect = new DropShadowEffect
                        {
                            Color = System.Windows.Media.Color.FromRgb(0, 0, 0),
                            BlurRadius = 16,
                            Opacity = 0.45,
                            ShadowDepth = 2
                        };
                    }
                    else
                    {
                        pillBorder.Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(245, 255, 255, 255));
                        pillBorder.BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(220, 203, 213, 225));
                        pillBorder.Effect = new DropShadowEffect
                        {
                            Color = System.Windows.Media.Color.FromRgb(15, 23, 42),
                            BlurRadius = 12,
                            Opacity = 0.12,
                            ShadowDepth = 2
                        };
                    }
                }

                if (quotaTrack != null)
                {
                    quotaTrack.Stroke = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(51, 65, 85) : System.Windows.Media.Color.FromRgb(226, 232, 240));
                }

                if (txtQuotaPercent != null)
                {
                    txtQuotaPercent.Foreground = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(248, 250, 252) : System.Windows.Media.Color.FromRgb(15, 23, 42));
                }

                UpdateQuota(lastQuota5h);
            });
        }

        public void CheckDocking()
        {
            if (isDragging) return;
            Rect area = SystemParameters.WorkArea;
            BeginAnimation(Window.LeftProperty, null);
            BeginAnimation(Window.TopProperty, null);
            Left = Math.Max(area.Left, Math.Min(Left, area.Right - Width));
            Top = Math.Max(area.Top, Math.Min(Top, area.Bottom - Height));
            Opacity = 1.0;
        }

        public void SetRefreshing(bool refreshing)
        {
            isRefreshing = refreshing;
        }

        public void UpdateQuota(int quota5h)
        {
            lastQuota5h = quota5h;

            Dispatcher.Invoke((Action)delegate
            {
                // Update 5-Hour Quota Single Ring
                if (quota5h >= 0)
                {
                    double hAngle = Math.Min(quota5h, 100) * 359.9 / 100.0;
                    pathQuotaArc.Data = CreateArcGeometry(21, 21, 18, 0, Math.Max(hAngle, 1.0));
                    pathQuotaArc.Stroke = (quota5h >= 50)
                        ? new SolidColorBrush(System.Windows.Media.Color.FromRgb(6, 182, 212)) // Cyan
                        : ((quota5h >= 20)
                            ? new SolidColorBrush(System.Windows.Media.Color.FromRgb(251, 191, 36)) // Amber
                            : new SolidColorBrush(System.Windows.Media.Color.FromRgb(244, 63, 94))); // Rose

                    txtQuotaPercent.Text = quota5h + "%";
                    txtQuotaPercent.FontSize = (quota5h == 100) ? 9.3 : 10.5;
                }
                else
                {
                    pathQuotaArc.Data = null;
                    txtQuotaPercent.Text = "--%";
                    txtQuotaPercent.FontSize = 10;
                }
            });
        }
    }

    public class MainWindow : Window
    {
        private Process nodeProcess;
        private string appDir;
        private string bridgeKey = "";
        private string apiUrl = "http://127.0.0.1:8787/";
        private string backendStartupError = "";
        private bool reusingBackendServer = false;
        private bool isSavingSettings = false;
        private DispatcherTimer refreshTimer;
        private System.Windows.Forms.NotifyIcon trayIcon;
        private JavaScriptSerializer jsonSerializer = new JavaScriptSerializer();
        private bool isOAuthPolling = false;
        private bool isCoreRunning = false;
        private bool isQuotaRefreshing = false;
        private bool isExiting = false;
        private bool autoRoundRobin = true;
        private string activeAccountId = "";
        private string lastActiveAccountId = "";
        private int lastAlerted5hQuota = 100;

        // UI Controls
        private TextBlock txtTopStatus;
        private System.Windows.Shapes.Ellipse dotTopStatus;
        private Button btnLaunchCodex;
        private Button btnRestore;
        private Button btnToggleCore;
        private Button btnToggleRoundRobin;
        private Button btnRefreshQuota;
        private Button btnToggleTheme;
        private Button btnOpenSettings;
        private ModelPickerControl modelPicker;
        private StackPanel panelAccounts;
        private TextBlock txtCodexStatus;
        private TextBlock txtMetricCore;
        private TextBlock txtMetricAccounts;
        private TextBlock txtMetricRouting;
        private TextBlock txtMetricRoutingDetail;
        private TextBlock txtMetricChannels;
        private TextBlock txtMetricChannelsDetail;
        private Border badgeMode;
        private TextBlock txtMode;
        private Border toastContainer;
        private TextBlock txtToastMessage;
        private DispatcherTimer toastTimer;

        // Navigation & Dedicated Proxy Page Controls
        private string currentView = "dashboard";
        private Button btnNavDashboard;
        private Button btnNavProxySettings;
        private ScrollViewer proxySettingsScroll;
        private RadioButton rbProxyModeDefault;
        private RadioButton rbProxyModeIsolated;
        private string currentNetworkBackend = "embedded-mihomo";
        private TextBox txtChannelLimit;
        private CheckBox chkManualPorts;
        private TextBox txtManualPorts;
        private TextBlock txtPlannedPorts;
        private TextBox txtProxySubUrl;
        private List<Dictionary<string, object>> customSingleNodes = new List<Dictionary<string, object>>();
        private StackPanel panelCustomNodesList;
        private TextBox txtNewNodeInput;
        private TextBox txtNewNodeName;
        private Button btnAddCustomNode;
        private RadioButton rbImportSubLink;
        private RadioButton rbImportAccount;
        private StackPanel panelImportSubLink;
        private StackPanel panelImportAccount;
        private TextBox txtProxyApiBaseUrl;
        private TextBox txtProxyAccountEmail;
        private PasswordBox txtProxyAccountPassword;
        private StackPanel panelEgressCards;
        private TextBlock txtProxySyncStatus;
        private Border cardNodeSelector;
        private TextBlock txtNodeSelectorSummary;
        private StackPanel panelAvailableNodesList;
        private List<Dictionary<string, object>> currentFetchedNodes = new List<Dictionary<string, object>>();
        private List<CheckBox> nodeCheckBoxes = new List<CheckBox>();
        private Dictionary<string, int> nodeLatencies = new Dictionary<string, int>();
        private Dictionary<string, int> egressLatencies = new Dictionary<string, int>();
        private Dictionary<string, string> nodeLatencyLabels = new Dictionary<string, string>();
        private Dictionary<string, string> egressLatencyLabels = new Dictionary<string, string>();
        private Dictionary<string, Border> nodeLatencyPills = new Dictionary<string, Border>();
        private Dictionary<string, TextBlock> nodeLatencyTexts = new Dictionary<string, TextBlock>();
        private List<Button> candidatePingButtons = new List<Button>();
        private HashSet<Button> activeSinglePingButtons = new HashSet<Button>();
        private HashSet<string> selectedCandidateNodeIds = new HashSet<string>();
        private bool hasCandidateSelection = false;
        private bool isCandidatePingRunning = false;
        private Button btnPingCandidateNodes;
        private ArrayList currentEgressPlanList = new ArrayList();
        private ArrayList currentActiveEgressPlanList = new ArrayList();
        private ArrayList currentPendingEgressPlanList = new ArrayList();
        private string currentActivationState = "inactive";
        private Button btnPreparePlan;
        private Button btnCommitPending;
        private Button btnVerifyActivation;
        private Button btnRollbackActivation;
        private int hotApplyGeneration = 0;
        private bool isHotApplyRunning = false;

        // Settings Modal Controls & State
        private Border settingsOverlay;
        private CheckBox chkSettingsAutoStart;
        private CheckBox chkSettingsStartMinimized;
        private CheckBox chkSettingsMinimizeOnLaunch;
        private CheckBox chkSettingsFloatingHud;
        private RadioButton rbSettingsCloseTray;
        private RadioButton rbSettingsCloseExit;
        private TextBox txtSettingsPort;
        private TextBox txtSettingsCodexPath;
        private System.Windows.Forms.ToolStripMenuItem trayModelsMenu;
        private System.Windows.Forms.ToolStripMenuItem trayHudMenu;
        private System.Windows.Forms.ContextMenuStrip trayContextMenu;

        // Floating HUD State
        private FloatingHudWindow floatingHud;
        private bool showFloatingHud = false;
        private double floatingHudX = -1;
        private double floatingHudY = -1;

        private bool autoStartBoot = false;
        private bool startMinimized = false;
        private bool minimizeOnCodexLaunch = true;
        private string closeAction = "tray"; // "tray" or "exit"
        private int proxyPort = 8787;
        private string customCodexPath = "";
        private bool isSilentStart = false;

        // Theme Controls
        private Grid rootGrid;
        private Border topBarBorder;
        private Border footerBorder;
        private ScrollViewer mainScroll;

        // Theme State & Dynamic Slate Palette (C# 5 Compatible)
        private bool isDarkMode = false;
        private System.Windows.Media.Color ColBg { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(11, 15, 25) : System.Windows.Media.Color.FromRgb(248, 250, 252); } }
        private System.Windows.Media.Color ColCard { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(21, 29, 46) : System.Windows.Media.Color.FromRgb(255, 255, 255); } }
        private System.Windows.Media.Color ColCardMuted { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(30, 41, 59) : System.Windows.Media.Color.FromRgb(241, 245, 249); } }
        private System.Windows.Media.Color ColBorder { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(45, 59, 83) : System.Windows.Media.Color.FromRgb(226, 232, 240); } }
        private System.Windows.Media.Color ColPrimary { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(56, 189, 248) : System.Windows.Media.Color.FromRgb(37, 99, 235); } }
        private System.Windows.Media.Color ColPrimaryDark { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(2, 132, 199) : System.Windows.Media.Color.FromRgb(29, 78, 216); } }
        private System.Windows.Media.Color ColPrimaryLight { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(30, 58, 95) : System.Windows.Media.Color.FromRgb(239, 246, 255); } }
        private System.Windows.Media.Color ColTextMain { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(248, 250, 252) : System.Windows.Media.Color.FromRgb(15, 23, 42); } }
        private System.Windows.Media.Color ColTextMuted { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(148, 163, 184) : System.Windows.Media.Color.FromRgb(71, 85, 105); } }
        private System.Windows.Media.Color ColGreen { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(52, 211, 153) : System.Windows.Media.Color.FromRgb(16, 185, 129); } }
        private System.Windows.Media.Color ColAmber { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(251, 191, 36) : System.Windows.Media.Color.FromRgb(245, 158, 11); } }
        private System.Windows.Media.Color ColRed { get { return isDarkMode ? System.Windows.Media.Color.FromRgb(248, 113, 113) : System.Windows.Media.Color.FromRgb(239, 68, 68); } }

        private System.Windows.Media.Color GetQuotaColor(int percent)
        {
            if (percent > 50)
            {
                return isDarkMode
                    ? System.Windows.Media.Color.FromRgb(56, 189, 248)   // Sky Blue 400
                    : System.Windows.Media.Color.FromRgb(2, 132, 199);    // Sky Blue 600
            }
            else if (percent > 20)
            {
                return isDarkMode
                    ? System.Windows.Media.Color.FromRgb(251, 191, 36)   // Amber 400
                    : System.Windows.Media.Color.FromRgb(245, 158, 11);   // Amber 500
            }
            else
            {
                return isDarkMode
                    ? System.Windows.Media.Color.FromRgb(248, 113, 113)  // Red 400
                    : System.Windows.Media.Color.FromRgb(239, 68, 68);    // Red 500
            }
        }

        public MainWindow(bool isSilent = false)
        {
            isSilentStart = isSilent;
            appDir = AppDomain.CurrentDomain.BaseDirectory;
            string configuredPort = Environment.GetEnvironmentVariable("BRIDGE_PORT");
            if (!string.IsNullOrWhiteSpace(configuredPort)
                && (!int.TryParse(configuredPort, out proxyPort) || proxyPort < 1 || proxyPort > 65535))
            {
                proxyPort = 8787;
                backendStartupError = "BRIDGE_PORT 必须是 1 到 65535 之间的整数";
            }
            apiUrl = "http://127.0.0.1:" + proxyPort + "/";
            LoadUiPreferences();
            InitializeComponent();
            InitializeTrayAndIcon();
            StartBackendServer();

            refreshTimer = new DispatcherTimer();
            refreshTimer.Interval = TimeSpan.FromSeconds(2.5);
            refreshTimer.Tick += (s, e) => FetchDashboardData();
            refreshTimer.Start();

            if (showFloatingHud)
            {
                ToggleFloatingHud(true);
            }

            if (isSilentStart)
            {
                WindowState = WindowState.Minimized;
                Hide();
            }
        }

        private Bitmap GenerateBrandBitmap(int size)
        {
            Bitmap bmp = new Bitmap(size, size);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.Clear(System.Drawing.Color.Transparent);

                int pad = size >= 64 ? 4 : (size >= 32 ? 2 : 1);
                int r = (int)(size * 0.23f);
                System.Drawing.Rectangle rect = new System.Drawing.Rectangle(pad, pad, size - pad * 2, size - pad * 2);

                // 1. Superellipse Squircle Path
                using (GraphicsPath path = new GraphicsPath())
                {
                    path.AddArc(rect.X, rect.Y, r * 2, r * 2, 180, 90);
                    path.AddArc(rect.Right - r * 2, rect.Y, r * 2, r * 2, 270, 90);
                    path.AddArc(rect.Right - r * 2, rect.Bottom - r * 2, r * 2, r * 2, 0, 90);
                    path.AddArc(rect.X, rect.Bottom - r * 2, r * 2, r * 2, 90, 90);
                    path.CloseFigure();

                    // 2. Cosmic Dark Slate / Electric Azure Gradient (Depth & Modernity)
                    using (System.Drawing.Drawing2D.LinearGradientBrush bgBrush = new System.Drawing.Drawing2D.LinearGradientBrush(
                        new System.Drawing.Point(0, 0), new System.Drawing.Point(size, size),
                        System.Drawing.Color.FromArgb(11, 19, 43),    // #0B132B Deep Space Navy
                        System.Drawing.Color.FromArgb(29, 78, 216)))   // #1D4ED8 Electric Blue
                    {
                        g.FillPath(bgBrush, path);
                    }

                    // 3. Ambient Top Glow
                    using (System.Drawing.Drawing2D.LinearGradientBrush topGlow = new System.Drawing.Drawing2D.LinearGradientBrush(
                        new System.Drawing.Point(0, 0), new System.Drawing.Point(0, size),
                        System.Drawing.Color.FromArgb(50, 56, 189, 248),  // Sky Blue #38BDF8
                        System.Drawing.Color.FromArgb(0, 11, 19, 43)))
                    {
                        g.FillPath(topGlow, path);
                    }

                    // 4. Subtle Outer Neon Edge
                    float borderW = size >= 64 ? 1.8f : (size >= 32 ? 1.2f : 0.8f);
                    using (System.Drawing.Drawing2D.LinearGradientBrush borderBrush = new System.Drawing.Drawing2D.LinearGradientBrush(
                        new System.Drawing.Point(0, 0), new System.Drawing.Point(size, size),
                        System.Drawing.Color.FromArgb(190, 56, 189, 248),  // Neon Cyan #38BDF8
                        System.Drawing.Color.FromArgb(90, 168, 85, 247)))   // Neon Violet #A855F7
                    using (System.Drawing.Pen borderPen = new System.Drawing.Pen(borderBrush, borderW))
                    {
                        g.DrawPath(borderPen, path);
                    }
                }

                // 5. Artistic Quantum Synapse Bridge Arc (Overarching gravity beam)
                if (size >= 20)
                {
                    float arcW = size >= 128 ? 6.0f : (size >= 64 ? 3.4f : (size >= 32 ? 2.0f : 1.4f));
                    using (System.Drawing.Drawing2D.LinearGradientBrush arcBrush = new System.Drawing.Drawing2D.LinearGradientBrush(
                        new System.Drawing.Point(0, 0), new System.Drawing.Point(size, size),
                        System.Drawing.Color.FromArgb(255, 56, 189, 248),   // Cyan #38BDF8
                        System.Drawing.Color.FromArgb(255, 192, 132, 252))) // Violet #C084FC
                    using (System.Drawing.Pen bridgePen = new System.Drawing.Pen(arcBrush, arcW))
                    {
                        bridgePen.StartCap = LineCap.Round;
                        bridgePen.EndCap = LineCap.Round;
                        g.DrawArc(bridgePen, (int)(size * 0.16), (int)(size * 0.16), (int)(size * 0.68), (int)(size * 0.50), 185, 170);
                    }

                    // Bridge center glowing pulse node
                    if (size >= 32)
                    {
                        int dotSize = Math.Max(3, (int)(size * 0.055f));
                        int dotX = (int)(size * 0.50f) - dotSize / 2;
                        int dotY = (int)(size * 0.16f) - dotSize / 2;
                        using (SolidBrush dotBrush = new SolidBrush(System.Drawing.Color.FromArgb(255, 255, 255)))
                        {
                            g.FillEllipse(dotBrush, dotX, dotY, dotSize, dotSize);
                        }
                    }
                }

                // 6. Stylized "ABC" Typography with Perfect Vertical & Horizontal Centering
                float fontSize;
                if (size <= 16) fontSize = 7.5f;
                else if (size <= 24) fontSize = 10.0f;
                else if (size <= 32) fontSize = 13.0f;
                else if (size <= 48) fontSize = 19.5f;
                else if (size <= 64) fontSize = 26.0f;
                else if (size <= 128) fontSize = 52.0f;
                else fontSize = 104.0f;

                using (Font font = new Font("Segoe UI", fontSize, System.Drawing.FontStyle.Bold, GraphicsUnit.Pixel))
                {
                    StringFormat sf = new StringFormat
                    {
                        Alignment = StringAlignment.Center,
                        LineAlignment = StringAlignment.Center
                    };

                    float yOffset = size >= 32 ? (size * 0.09f) : (size >= 20 ? (size * 0.05f) : 0f);
                    RectangleF textRect = new RectangleF(0, yOffset, size, size);

                    using (SolidBrush textBrush = new SolidBrush(System.Drawing.Color.FromArgb(255, 255, 255)))
                    {
                        g.DrawString("ABC", font, textBrush, textRect, sf);
                    }
                }
            }
            return bmp;
        }

        private void InitializeTrayAndIcon()
        {
            Bitmap bmp32 = GenerateBrandBitmap(32);
            IntPtr hIcon = bmp32.GetHicon();
            System.Drawing.Icon ico = System.Drawing.Icon.FromHandle(hIcon);

            this.Icon = Imaging.CreateBitmapSourceFromHIcon(hIcon, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());

            trayContextMenu = new System.Windows.Forms.ContextMenuStrip();
            trayContextMenu.ShowImageMargin = false;
            trayContextMenu.ShowCheckMargin = false;
            trayContextMenu.Font = new System.Drawing.Font("Microsoft YaHei UI", 9f, System.Drawing.FontStyle.Regular);
            trayContextMenu.Padding = new System.Windows.Forms.Padding(2, 3, 2, 3);

            var itemOpen = new System.Windows.Forms.ToolStripMenuItem("🌟 打开主界面", null, (s, e) => ShowAndActivate()) { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) };
            itemOpen.Font = new System.Drawing.Font("Microsoft YaHei UI", 9f, System.Drawing.FontStyle.Bold);
            trayContextMenu.Items.Add(itemOpen);

            trayContextMenu.Items.Add(new System.Windows.Forms.ToolStripMenuItem("🚀 启动 Codex", null, (s, e) => LaunchCodexService()) { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) });
            trayContextMenu.Items.Add(new System.Windows.Forms.ToolStripMenuItem("🛡️ 恢复官方配置", null, (s, e) => RestoreOfficialConfig()) { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) });

            trayModelsMenu = new System.Windows.Forms.ToolStripMenuItem("🤖 快速切换生效模型") { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) };
            var dropDownMenu = trayModelsMenu.DropDown as System.Windows.Forms.ToolStripDropDownMenu;
            if (dropDownMenu != null)
            {
                dropDownMenu.ShowImageMargin = false;
                dropDownMenu.ShowCheckMargin = false;
            }
            trayModelsMenu.DropDown.Font = new System.Drawing.Font("Microsoft YaHei UI", 9f, System.Drawing.FontStyle.Regular);
            trayModelsMenu.DropDown.Padding = new System.Windows.Forms.Padding(2, 3, 2, 3);
            trayModelsMenu.DropDownItems.Add(new System.Windows.Forms.ToolStripMenuItem("正在同步模型列表...", null, (s, e) => { }));
            trayContextMenu.Items.Add(trayModelsMenu);

            trayHudMenu = new System.Windows.Forms.ToolStripMenuItem((showFloatingHud ? "✓ " : "    ") + "桌面额度悬浮窗", null, (s, e) => ToggleFloatingHud(!showFloatingHud)) { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) };
            trayContextMenu.Items.Add(trayHudMenu);

            trayContextMenu.Items.Add(new System.Windows.Forms.ToolStripMenuItem("⚙️ 偏好设置", null, (s, e) => { ShowAndActivate(); OpenSettingsModal(); }) { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) });
            trayContextMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            trayContextMenu.Items.Add(new System.Windows.Forms.ToolStripMenuItem("🚪 退出程序", null, (s, e) => ExitApplication()) { Margin = new System.Windows.Forms.Padding(0, 1, 0, 1) });

            trayIcon = new System.Windows.Forms.NotifyIcon();
            trayIcon.Text = "Antigravity Bridge Codex (ABC)";
            trayIcon.Icon = ico;
            trayIcon.ContextMenuStrip = trayContextMenu;
            trayIcon.Visible = true;
            trayIcon.DoubleClick += (s, e) => ShowAndActivate();
        }

        private void InitializeComponent()
        {
            double availableWidth = Math.Max(1, SystemParameters.WorkArea.Width - 24);
            double availableHeight = Math.Max(1, SystemParameters.WorkArea.Height - 24);
            Title = "Antigravity Bridge Codex (ABC)";
            Width = Math.Min(1060, availableWidth);
            Height = Math.Min(750, availableHeight);
            MinWidth = Math.Min(900, availableWidth);
            MinHeight = Math.Min(620, availableHeight);
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            FontFamily = new System.Windows.Media.FontFamily("Microsoft YaHei UI");
            FontSize = 12;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.ClearType);
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            TextOptions.SetTextHintingMode(this, TextHintingMode.Fixed);
            RenderOptions.SetClearTypeHint(this, ClearTypeHint.Enabled);

            rootGrid = new Grid();
            Content = rootGrid;

            BuildUI();

            StateChanged += MainWindow_StateChanged;
            SizeChanged += (s, e) => ApplyResponsiveLayout();
            Closing += MainWindow_Closing;
        }

        private void BuildUI()
        {
            Background = new SolidColorBrush(ColBg);
            Foreground = new SolidColorBrush(ColTextMain);

            rootGrid.Children.Clear();
            rootGrid.RowDefinitions.Clear();
            rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(68) });  // Topbar
            rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Main Content
            rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(36) });  // Footer

            // 1. TOPBAR
            topBarBorder = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(0, 0, 0, 1),
                Padding = new Thickness(28, 0, 28, 0)
            };
            Grid topGrid = new Grid();
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            // Brand App Icon Image
            StackPanel brandPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            Border logoContainer = new Border
            {
                Width = 36,
                Height = 36,
                CornerRadius = new CornerRadius(9),
                Margin = new Thickness(0, 0, 12, 0),
                Effect = new DropShadowEffect { Color = ColPrimary, BlurRadius = 8, Opacity = 0.25, ShadowDepth = 1 }
            };
            System.Windows.Controls.Image logoImg = new System.Windows.Controls.Image
            {
                Source = GenerateWpfIconSource(64),
                Width = 36,
                Height = 36
            };
            RenderOptions.SetBitmapScalingMode(logoImg, BitmapScalingMode.HighQuality);
            logoContainer.Child = logoImg;
            brandPanel.Children.Add(logoContainer);

            // Navigation Tabs (仪表盘 vs 代理配置)
            StackPanel navPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            btnNavDashboard = CreateButton("🏠 仪表盘", ColPrimaryLight, new SolidColorBrush(ColPrimaryDark), 11.5, true);
            btnNavDashboard.Padding = new Thickness(12, 5, 12, 5);
            btnNavDashboard.Margin = new Thickness(0, 0, 6, 0);
            btnNavDashboard.Click += (s, e) => SwitchToView("dashboard");
            navPanel.Children.Add(btnNavDashboard);

            btnNavProxySettings = CreateButton("🌐 代理配置", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5);
            btnNavProxySettings.Padding = new Thickness(12, 5, 12, 5);
            btnNavProxySettings.Click += (s, e) => SwitchToView("proxy");
            navPanel.Children.Add(btnNavProxySettings);

            brandPanel.Children.Add(navPanel);
            Grid.SetColumn(brandPanel, 0);
            topGrid.Children.Add(brandPanel);

            // Right Status & Actions
            StackPanel rightTop = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            dotTopStatus = new System.Windows.Shapes.Ellipse
            {
                Width = 9,
                Height = 9,
                Fill = new SolidColorBrush(ColGreen),
                Margin = new Thickness(0, 0, 8, 0)
            };
            txtTopStatus = new TextBlock { Text = "等待本地服务连接 (127.0.0.1:" + proxyPort + ")", FontSize = 12.5, Foreground = new SolidColorBrush(ColTextMuted), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 14, 0) };

            btnToggleTheme = CreateButton(isDarkMode ? "☀️ 浅色" : "🌙 深色", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5);
            btnToggleTheme.Padding = new Thickness(12, 6, 12, 6);
            btnToggleTheme.Margin = new Thickness(0, 0, 8, 0);
            btnToggleTheme.Click += (s, e) => ToggleTheme();

            btnOpenSettings = CreateButton("⚙️ 设置", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5);
            btnOpenSettings.Padding = new Thickness(12, 6, 12, 6);
            btnOpenSettings.Margin = new Thickness(0, 0, 10, 0);
            btnOpenSettings.Click += (s, e) => OpenSettingsModal();

            btnToggleCore = CreateButton(isCoreRunning ? "停止服务" : "启动核心", ColCardMuted, new SolidColorBrush(ColTextMain), 12);
            btnToggleCore.Padding = new Thickness(14, 6, 14, 6);
            btnToggleCore.Click += (s, e) => ToggleCoreService();

            rightTop.Children.Add(dotTopStatus);
            rightTop.Children.Add(txtTopStatus);
            rightTop.Children.Add(btnToggleTheme);
            rightTop.Children.Add(btnOpenSettings);
            rightTop.Children.Add(btnToggleCore);
            Grid.SetColumn(rightTop, 2);
            topGrid.Children.Add(rightTop);

            topBarBorder.Child = topGrid;
            Grid.SetRow(topBarBorder, 0);
            rootGrid.Children.Add(topBarBorder);

            // 2. MAIN SCROLL BODY
            mainScroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(28, 20, 28, 20) };
            StackPanel body = new StackPanel();

            // Section 0: Metrics Row
            Grid metricsGrid = new Grid { Margin = new Thickness(0, 0, 0, 20) };
            metricsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            metricsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            metricsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            metricsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            metricsGrid.Children.Add(CreateMetricCard("CORE", isCoreRunning ? "ON" : "OFF", "CLIProxyAPI 核心", 0, out txtMetricCore));
            metricsGrid.Children.Add(CreateMetricCard("ACCOUNTS", "0", "已挂载凭据", 1, out txtMetricAccounts));
            metricsGrid.Children.Add(CreateMetricCard("ROUTING", "未配置", "等待账号路由", 2, out txtMetricRouting, out txtMetricRoutingDetail));
            Border channelsMetricCard = CreateMetricCard("CHANNELS", "0 / 5", "尚未建立独立通道", 3, out txtMetricChannels, out txtMetricChannelsDetail);
            channelsMetricCard.Cursor = Cursors.Hand;
            channelsMetricCard.MouseLeftButtonUp += (s, e) => SwitchToView("proxy");
            metricsGrid.Children.Add(channelsMetricCard);
            body.Children.Add(metricsGrid);

            // Section 1: Hero Launch Card
            Border heroCard = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(16),
                Padding = new Thickness(24),
                Margin = new Thickness(0, 0, 0, 20)
            };
            Grid heroGrid = new Grid();
            heroGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            heroGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(270) });

            StackPanel heroLeft = new StackPanel { VerticalAlignment = VerticalAlignment.Center };

            // Kicker Badges
            StackPanel badgeRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 10) };
            badgeMode = new Border
            {
                Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(40, 245, 158, 11)), // Amber
                BorderBrush = new SolidColorBrush(ColAmber),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(8, 3, 8, 3),
                Margin = new Thickness(0, 0, 8, 0)
            };
            txtMode = new TextBlock { Text = "🔒 官方原生模式", FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(isDarkMode ? System.Windows.Media.Color.FromRgb(251, 191, 36) : System.Windows.Media.Color.FromRgb(180, 83, 9)) };
            badgeMode.Child = txtMode;
            badgeRow.Children.Add(badgeMode);

            Border autoRestorePill = new Border
            {
                Background = new SolidColorBrush(ColCardMuted),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(8, 3, 8, 3)
            };
            autoRestorePill.Child = new TextBlock { Text = "🛡️ 关窗自动还原官方", FontSize = 10.5, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMuted) };
            badgeRow.Children.Add(autoRestorePill);
            heroLeft.Children.Add(badgeRow);

            // Headline
            TextBlock heroTitle = new TextBlock
            {
                Text = "把可用模型，接到本地 Codex。",
                FontSize = 21,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(ColTextMain),
                Margin = new Thickness(0, 0, 0, 6)
            };
            heroLeft.Children.Add(heroTitle);

            txtCodexStatus = new TextBlock
            {
                Text = "",
                FontSize = 12,
                Foreground = new SolidColorBrush(ColTextMuted),
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 18,
                Margin = new Thickness(0, 0, 0, 14),
                Visibility = Visibility.Collapsed
            };
            heroLeft.Children.Add(txtCodexStatus);

            // Model Switcher Line
            StackPanel modelRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            modelRow.Children.Add(new TextBlock { Text = "生效模型：", FontSize = 12.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), VerticalAlignment = VerticalAlignment.Center });

            modelPicker = new ModelPickerControl { Margin = new Thickness(0, 0, 12, 0) };
            modelPicker.SetTheme(isDarkMode);
            modelPicker.ModelSelected += (modelId) => OnModelSelected(modelId);
            modelRow.Children.Add(modelPicker);

            heroLeft.Children.Add(modelRow);
            Grid.SetColumn(heroLeft, 0);
            heroGrid.Children.Add(heroLeft);

            // Right Hero Launch Button & Restore Button
            StackPanel heroRight = new StackPanel { VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Right };
            btnLaunchCodex = new Button
            {
                Width = 240,
                Height = 62,
                Background = new SolidColorBrush(ColPrimary),
                Foreground = System.Windows.Media.Brushes.White,
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand
            };
            ControlTemplate btnTemplate = new ControlTemplate(typeof(Button));
            FrameworkElementFactory borderFactory = new FrameworkElementFactory(typeof(Border));
            borderFactory.SetValue(Border.CornerRadiusProperty, new CornerRadius(12));

            System.Windows.Media.LinearGradientBrush btnGradient = new System.Windows.Media.LinearGradientBrush(
                ColPrimary,
                ColPrimaryDark,
                new System.Windows.Point(0, 0),
                new System.Windows.Point(1, 1)
            );
            borderFactory.SetValue(Border.BackgroundProperty, btnGradient);

            FrameworkElementFactory contentFactory = new FrameworkElementFactory(typeof(ContentPresenter));
            contentFactory.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            contentFactory.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            borderFactory.AppendChild(contentFactory);
            btnTemplate.VisualTree = borderFactory;
            btnLaunchCodex.Template = btnTemplate;

            StackPanel btnContent = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
            TextBlock btnMainText = new TextBlock
            {
                Text = "🚀 启动 Codex",
                FontSize = 16,
                FontWeight = FontWeights.Bold,
                Foreground = System.Windows.Media.Brushes.White,
                HorizontalAlignment = HorizontalAlignment.Center
            };
            TextBlock btnSubText = new TextBlock
            {
                Text = "一键接管 · 关窗即还原",
                FontSize = 10,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromArgb(220, 255, 255, 255)),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 2, 0, 0)
            };
            btnContent.Children.Add(btnMainText);
            btnContent.Children.Add(btnSubText);
            btnLaunchCodex.Content = btnContent;
            btnLaunchCodex.Click += (s, e) => LaunchCodexService();
            heroRight.Children.Add(btnLaunchCodex);

            btnRestore = CreateButton("🛡️ 恢复官方配置", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5, false);
            btnRestore.Width = 240;
            btnRestore.Height = 32;
            btnRestore.Margin = new Thickness(0, 8, 0, 0);
            btnRestore.Click += (s, e) => RestoreOfficialConfig();
            heroRight.Children.Add(btnRestore);

            Grid.SetColumn(heroRight, 1);
            heroGrid.Children.Add(heroRight);

            heroCard.Child = heroGrid;

            // Section 2: Accounts & Quotas Header (Includes Round-Robin Mode Toggle)
            Grid accHeaderGrid = new Grid { Margin = new Thickness(0, 0, 0, 12) };
            accHeaderGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            accHeaderGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel accTitleGroup = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            TextBlock sectionNo = new TextBlock { Text = "02", FontFamily = new System.Windows.Media.FontFamily("Georgia"), FontStyle = FontStyles.Italic, FontSize = 20, Foreground = new SolidColorBrush(ColPrimary), Margin = new Thickness(0, 0, 8, 0) };
            TextBlock accTitle = new TextBlock { Text = "账号与额度", FontSize = 17, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 10, 0) };
            accTitleGroup.Children.Add(sectionNo);
            accTitleGroup.Children.Add(accTitle);
            Grid.SetColumn(accTitleGroup, 0);
            accHeaderGrid.Children.Add(accTitleGroup);

            StackPanel accActions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            // Round-Robin Mode Switch Button
            btnToggleRoundRobin = CreateButton(autoRoundRobin ? "🔄 自动轮询: 开启" : "🎯 手动指定: 开启", ColPrimaryLight, new SolidColorBrush(ColPrimaryDark), 11.5, true);
            btnToggleRoundRobin.Padding = new Thickness(12, 5, 12, 5);
            btnToggleRoundRobin.Margin = new Thickness(0, 0, 8, 0);
            btnToggleRoundRobin.Click += (s, e) => ToggleRoundRobinMode();
            accActions.Children.Add(btnToggleRoundRobin);

            btnRefreshQuota = CreateButton("刷新额度", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5);
            btnRefreshQuota.Padding = new Thickness(12, 5, 12, 5);
            btnRefreshQuota.Click += (s, e) => RefreshQuota();
            accActions.Children.Add(btnRefreshQuota);

            Button btnAddAccount = CreateButton("+ 登录 Google 账号", ColPrimary, System.Windows.Media.Brushes.White, 11.5, true);
            btnAddAccount.Padding = new Thickness(14, 5, 14, 5);
            btnAddAccount.Margin = new Thickness(8, 0, 0, 0);
            btnAddAccount.Click += (s, e) => ShowProxyNodeSelectorDialog();
            accActions.Children.Add(btnAddAccount);

            Grid.SetColumn(accActions, 1);
            accHeaderGrid.Children.Add(accActions);

            body.Children.Add(heroCard);
            body.Children.Add(accHeaderGrid);
            panelAccounts = new StackPanel();
            body.Children.Add(panelAccounts);

            mainScroll.Content = body;
            Grid.SetRow(mainScroll, 1);
            rootGrid.Children.Add(mainScroll);

            proxySettingsScroll = BuildProxySettingsView();
            Grid.SetRow(proxySettingsScroll, 1);
            rootGrid.Children.Add(proxySettingsScroll);

            // 3. FOOTER
            footerBorder = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(0, 1, 0, 0),
                Padding = new Thickness(28, 0, 28, 0)
            };
            Grid footerGrid = new Grid();
            footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            TextBlock footLeft = new TextBlock { Text = "ANTIGRAVITY CODEX BRIDGE", FontFamily = new System.Windows.Media.FontFamily("Consolas"), FontSize = 9.5, Foreground = new SolidColorBrush(ColTextMuted), VerticalAlignment = VerticalAlignment.Center };
            TextBlock footRight = new TextBlock { Text = "LOCAL-FIRST / PRESERVE LOGIN & HISTORY", FontFamily = new System.Windows.Media.FontFamily("Consolas"), FontSize = 9.5, Foreground = new SolidColorBrush(ColTextMuted), VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(footLeft, 0);
            Grid.SetColumn(footRight, 2);
            footerGrid.Children.Add(footLeft);
            footerGrid.Children.Add(footRight);
            footerBorder.Child = footerGrid;
            Grid.SetRow(footerBorder, 2);
            rootGrid.Children.Add(footerBorder);

            // 4. IN-APP CENTER FLOATING TOAST / HUD NOTIFICATION
            toastContainer = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColPrimary),
                BorderThickness = new Thickness(1.5),
                CornerRadius = new CornerRadius(16),
                Padding = new Thickness(26, 14, 30, 14),
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, -40, 0, 0),
                Visibility = Visibility.Collapsed,
                Opacity = 0
            };
            Grid.SetRowSpan(toastContainer, 3);
            Panel.SetZIndex(toastContainer, 9999);

            StackPanel toastSp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Border toastIcon = new Border
            {
                Width = 26,
                Height = 26,
                CornerRadius = new CornerRadius(13),
                Background = new SolidColorBrush(ColPrimaryLight),
                Margin = new Thickness(0, 0, 12, 0)
            };
            toastIcon.Child = new TextBlock
            {
                Text = "✓",
                FontSize = 14,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(ColPrimary),
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            toastSp.Children.Add(toastIcon);

            txtToastMessage = new TextBlock
            {
                Text = "账号已切换",
                FontSize = 14,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(ColTextMain),
                VerticalAlignment = VerticalAlignment.Center
            };
            toastSp.Children.Add(txtToastMessage);
            toastContainer.Child = toastSp;
            rootGrid.Children.Add(toastContainer);

            // 5. SETTINGS MODAL OVERLAY
            settingsOverlay = new Border
            {
                Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(175, 0, 0, 0)),
                Visibility = Visibility.Collapsed,
                Opacity = 0
            };
            Grid.SetRowSpan(settingsOverlay, 3);
            Panel.SetZIndex(settingsOverlay, 9998);

            Border modalCard = new Border
            {
                Width = 560,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(16),
                Padding = new Thickness(28, 22, 28, 24)
            };

            StackPanel modalSp = new StackPanel();

            // Modal Header (Title + Subtitle + Close '✕')
            Grid mHead = new Grid { Margin = new Thickness(0, 0, 0, 16) };
            mHead.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            mHead.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel mTitleSp = new StackPanel();
            mTitleSp.Children.Add(new TextBlock { Text = "⚙️ 偏好设置", FontWeight = FontWeights.Bold, FontSize = 17, Foreground = new SolidColorBrush(ColTextMain) });
            mTitleSp.Children.Add(new TextBlock { Text = "自定义系统启动、网络端口与 Codex 联动行为", FontSize = 11, Foreground = new SolidColorBrush(ColTextMuted), Margin = new Thickness(0, 2, 0, 0) });
            Grid.SetColumn(mTitleSp, 0);
            mHead.Children.Add(mTitleSp);

            Button btnCloseModal = new Button
            {
                Content = "✕",
                FontSize = 14,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(ColTextMuted),
                Background = System.Windows.Media.Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand,
                Padding = new Thickness(6, 2, 6, 2)
            };
            btnCloseModal.Click += (s, e) => CloseSettingsModal();
            Grid.SetColumn(btnCloseModal, 1);
            mHead.Children.Add(btnCloseModal);
            modalSp.Children.Add(mHead);

            // Group 1: System & Startup
            modalSp.Children.Add(new TextBlock { Text = "🚀 系统与启动行为", FontWeight = FontWeights.Bold, FontSize = 12.5, Foreground = new SolidColorBrush(ColPrimary), Margin = new Thickness(0, 4, 0, 8) });

            chkSettingsAutoStart = new CheckBox
            {
                Content = " 开机自启动 (Windows 登录时自动在后台启动)",
                IsChecked = autoStartBoot,
                FontSize = 12,
                Foreground = new SolidColorBrush(ColTextMain),
                Margin = new Thickness(4, 0, 0, 6),
                Cursor = Cursors.Hand
            };
            chkSettingsAutoStart.Checked += (s, e) => { if (chkSettingsStartMinimized != null) chkSettingsStartMinimized.IsEnabled = true; };
            chkSettingsAutoStart.Unchecked += (s, e) => { if (chkSettingsStartMinimized != null) chkSettingsStartMinimized.IsEnabled = false; };
            modalSp.Children.Add(chkSettingsAutoStart);

            chkSettingsStartMinimized = new CheckBox
            {
                Content = " 开机静默启动至系统托盘 (不弹出大窗口打扰)",
                IsChecked = startMinimized,
                IsEnabled = autoStartBoot,
                FontSize = 12,
                Foreground = new SolidColorBrush(ColTextMain),
                Margin = new Thickness(24, 0, 0, 10),
                Cursor = Cursors.Hand
            };
            modalSp.Children.Add(chkSettingsStartMinimized);

            modalSp.Children.Add(new TextBlock { Text = "关闭窗口时的行为：", FontSize = 11.5, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(4, 2, 0, 6) });
            StackPanel rbSp = new StackPanel { Margin = new Thickness(20, 0, 0, 12) };
            rbSettingsCloseTray = new RadioButton
            {
                GroupName = "closeAction",
                Content = " 最小化到系统托盘后台运行 (推荐)",
                IsChecked = (closeAction != "exit"),
                FontSize = 11.5,
                Foreground = new SolidColorBrush(ColTextMain),
                Margin = new Thickness(0, 0, 0, 4),
                Cursor = Cursors.Hand
            };
            rbSettingsCloseExit = new RadioButton
            {
                GroupName = "closeAction",
                Content = " 彻底退出程序并自动还原 Codex 官方配置",
                IsChecked = (closeAction == "exit"),
                FontSize = 11.5,
                Foreground = new SolidColorBrush(ColTextMain),
                Cursor = Cursors.Hand
            };
            rbSp.Children.Add(rbSettingsCloseTray);
            rbSp.Children.Add(rbSettingsCloseExit);
            modalSp.Children.Add(rbSp);

            chkSettingsFloatingHud = new CheckBox
            {
                Content = " 开启桌面额度悬浮窗（仅显示 5H 额度，左键点击刷新）",
                IsChecked = showFloatingHud,
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(ColTextMain),
                Margin = new Thickness(4, 0, 0, 8),
                Cursor = Cursors.Hand
            };
            modalSp.Children.Add(chkSettingsFloatingHud);

            chkSettingsMinimizeOnLaunch = new CheckBox
            {
                Content = " 启动 Codex 后自动最小化主界面到系统托盘",
                IsChecked = minimizeOnCodexLaunch,
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(ColTextMain),
                Margin = new Thickness(4, 0, 0, 14),
                Cursor = Cursors.Hand
            };
            modalSp.Children.Add(chkSettingsMinimizeOnLaunch);

            // Group 2: Network & Proxy Port
            modalSp.Children.Add(new TextBlock { Text = "🌐 网络与端口", FontWeight = FontWeights.Bold, FontSize = 12.5, Foreground = new SolidColorBrush(ColPrimary), Margin = new Thickness(0, 6, 0, 8) });
            Grid portGrid = new Grid { Margin = new Thickness(4, 0, 0, 12) };
            portGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
            portGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(100) });
            portGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            TextBlock lblPort = new TextBlock { Text = "Bridge 服务端口：", FontSize = 12, Foreground = new SolidColorBrush(ColTextMain), VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(lblPort, 0);
            portGrid.Children.Add(lblPort);

            txtSettingsPort = new TextBox
            {
                Text = proxyPort.ToString(),
                IsReadOnly = true,
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Padding = new Thickness(8, 4, 8, 4),
                Background = new SolidColorBrush(ColCardMuted),
                Foreground = new SolidColorBrush(ColTextMain),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(txtSettingsPort, 1);
            portGrid.Children.Add(txtSettingsPort);

            TextBlock lblPortHint = new TextBlock { Text = "由 BRIDGE_PORT 设置；重启生效", FontSize = 11, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(ColTextMuted), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0) };
            Grid.SetColumn(lblPortHint, 2);
            portGrid.Children.Add(lblPortHint);
            modalSp.Children.Add(portGrid);

            // Group 3: Custom Codex Path
            modalSp.Children.Add(new TextBlock { Text = "🛡️ Codex 目录配置", FontWeight = FontWeights.Bold, FontSize = 12.5, Foreground = new SolidColorBrush(ColPrimary), Margin = new Thickness(0, 4, 0, 6) });
            modalSp.Children.Add(new TextBlock { Text = "Codex Home 数据目录（不是安装目录；留空保留当前设置）：", FontSize = 11, Foreground = new SolidColorBrush(ColTextMuted), Margin = new Thickness(4, 0, 0, 4) });

            Grid pathGrid = new Grid { Margin = new Thickness(4, 0, 0, 18) };
            pathGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pathGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(80) });

            txtSettingsCodexPath = new TextBox
            {
                Text = customCodexPath,
                FontSize = 11.5,
                Padding = new Thickness(8, 5, 8, 5),
                Background = new SolidColorBrush(ColCardMuted),
                Foreground = new SolidColorBrush(ColTextMain),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(txtSettingsCodexPath, 0);
            pathGrid.Children.Add(txtSettingsCodexPath);

            Button btnBrowse = CreateButton("📁 浏览", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5);
            btnBrowse.Padding = new Thickness(8, 4, 8, 4);
            btnBrowse.Margin = new Thickness(8, 0, 0, 0);
            btnBrowse.Click += (s, e) =>
            {
                var dlg = new System.Windows.Forms.FolderBrowserDialog();
                dlg.Description = "选择存放 config.toml 的 Codex Home 数据目录，不是程序安装目录";
                if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK)
                {
                    txtSettingsCodexPath.Text = dlg.SelectedPath;
                }
            };
            Grid.SetColumn(btnBrowse, 1);
            pathGrid.Children.Add(btnBrowse);
            modalSp.Children.Add(pathGrid);

            // Modal Actions (Check Updates, Cancel, Save)
            Grid mActionGrid = new Grid { Margin = new Thickness(0, 4, 0, 0) };
            mActionGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            mActionGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            mActionGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            Button btnCheckUpdate = CreateButton("🔄 检查更新", ColCardMuted, new SolidColorBrush(ColPrimary), 11.5);
            btnCheckUpdate.Padding = new Thickness(12, 6, 12, 6);
            btnCheckUpdate.Click += (s, e) => CheckForUpdates(false);
            Grid.SetColumn(btnCheckUpdate, 0);
            mActionGrid.Children.Add(btnCheckUpdate);

            StackPanel mRightButtons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
            Button btnCancel = CreateButton("取消", ColCardMuted, new SolidColorBrush(ColTextMain), 12);
            btnCancel.Padding = new Thickness(16, 6, 16, 6);
            btnCancel.Margin = new Thickness(0, 0, 10, 0);
            btnCancel.Click += (s, e) => CloseSettingsModal();
            mRightButtons.Children.Add(btnCancel);

            Button btnSave = CreateButton("💾 保存设置", ColPrimary, System.Windows.Media.Brushes.White, 12, true);
            btnSave.Padding = new Thickness(20, 6, 20, 6);
            btnSave.Click += (s, e) => SaveSettingsFromModal();
            mRightButtons.Children.Add(btnSave);

            Grid.SetColumn(mRightButtons, 2);
            mActionGrid.Children.Add(mRightButtons);

            modalSp.Children.Add(mActionGrid);
            modalCard.Child = modalSp;
            settingsOverlay.Child = modalCard;
            rootGrid.Children.Add(settingsOverlay);

            ApplyResponsiveLayout();
        }

        private void ApplyResponsiveLayout()
        {
            double currentWidth = ActualWidth > 0 ? ActualWidth : Width;
            bool compact = currentWidth < 920;

            if (txtTopStatus != null) txtTopStatus.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
            if (dotTopStatus != null) dotTopStatus.Margin = compact ? new Thickness(0, 0, 10, 0) : new Thickness(0, 0, 8, 0);
            if (topBarBorder != null) topBarBorder.Padding = compact ? new Thickness(18, 0, 18, 0) : new Thickness(28, 0, 28, 0);
            if (footerBorder != null) footerBorder.Padding = compact ? new Thickness(18, 0, 18, 0) : new Thickness(28, 0, 28, 0);
            if (mainScroll != null) mainScroll.Padding = compact ? new Thickness(18, 16, 18, 18) : new Thickness(28, 20, 28, 20);
            if (proxySettingsScroll != null) proxySettingsScroll.Padding = compact ? new Thickness(18, 16, 18, 18) : new Thickness(28, 24, 28, 28);
        }

        private void SetCodexStatus(string message)
        {
            if (txtCodexStatus == null) return;
            txtCodexStatus.Text = message ?? "";
            txtCodexStatus.Visibility = string.IsNullOrWhiteSpace(message) ? Visibility.Collapsed : Visibility.Visible;
        }

        private void ShowToast(string message)
        {
            Dispatcher.Invoke((Action)delegate
            {
                txtToastMessage.Text = message;
                toastContainer.Visibility = Visibility.Visible;
                toastContainer.Opacity = 0;

                var fadeIn = new System.Windows.Media.Animation.DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(180));
                toastContainer.BeginAnimation(UIElement.OpacityProperty, fadeIn);

                if (toastTimer != null) toastTimer.Stop();
                toastTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1900) };
                toastTimer.Tick += (s, e) =>
                {
                    toastTimer.Stop();
                    var fadeOut = new System.Windows.Media.Animation.DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(220));
                    fadeOut.Completed += (s2, e2) => { toastContainer.Visibility = Visibility.Collapsed; };
                    toastContainer.BeginAnimation(UIElement.OpacityProperty, fadeOut);
                };
                toastTimer.Start();
            });
        }

        private ImageSource GenerateWpfIconSource(int size)
        {
            Bitmap bmp = GenerateBrandBitmap(size);
            IntPtr hIcon = bmp.GetHicon();
            return Imaging.CreateBitmapSourceFromHIcon(hIcon, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
        }

        private Border CreateMetricCard(string label, string value, string subtext, int column, out TextBlock valBlock)
        {
            TextBlock ignored;
            return CreateMetricCard(label, value, subtext, column, out valBlock, out ignored);
        }

        private Border CreateMetricCard(string label, string value, string subtext, int column, out TextBlock valBlock, out TextBlock subBlock)
        {
            Border card = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(18, 14, 18, 14),
                Margin = new Thickness(column == 0 ? 0 : 6, 0, column == 3 ? 0 : 6, 0)
            };
            StackPanel sp = new StackPanel();
            TextBlock lbl = new TextBlock { Text = label, FontFamily = new System.Windows.Media.FontFamily("Consolas"), FontSize = 10, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMuted), Margin = new Thickness(0, 0, 0, 4) };
            valBlock = new TextBlock { Text = value, FontSize = 22, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 2) };
            subBlock = new TextBlock { Text = subtext, FontSize = 11, Foreground = new SolidColorBrush(ColTextMuted), TextTrimming = TextTrimming.CharacterEllipsis };
            sp.Children.Add(lbl);
            sp.Children.Add(valBlock);
            sp.Children.Add(subBlock);
            card.Child = sp;
            Grid.SetColumn(card, column);
            return card;
        }

        private Button CreateButton(string text, System.Windows.Media.Color bg, System.Windows.Media.Brush fg, double fontSize = 12, bool bold = false)
        {
            Button btn = new Button
            {
                Content = text,
                Background = new SolidColorBrush(bg),
                Foreground = fg,
                FontFamily = new System.Windows.Media.FontFamily("Microsoft YaHei UI"),
                FontSize = fontSize,
                FontWeight = bold ? FontWeights.Bold : FontWeights.Normal,
                Cursor = Cursors.Hand,
                BorderThickness = new Thickness(0),
                UseLayoutRounding = true,
                SnapsToDevicePixels = true
            };
            TextOptions.SetTextRenderingMode(btn, TextRenderingMode.ClearType);
            TextOptions.SetTextFormattingMode(btn, TextFormattingMode.Display);
            TextOptions.SetTextHintingMode(btn, TextHintingMode.Fixed);
            RenderOptions.SetClearTypeHint(btn, ClearTypeHint.Enabled);
            ControlTemplate template = new ControlTemplate(typeof(Button));
            FrameworkElementFactory border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
            border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
            FrameworkElementFactory presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            presenter.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            presenter.SetValue(FrameworkElement.MarginProperty, new TemplateBindingExtension(Button.PaddingProperty));
            border.AppendChild(presenter);
            template.VisualTree = border;
            btn.Template = template;
            return btn;
        }

        private const string RUN_REG_KEY = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string APP_REG_NAME = "AntigravityCodexBridge";

        private bool CheckRegistryAutoStart(out bool isSilent)
        {
            isSilent = false;
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(RUN_REG_KEY, false))
                {
                    if (key != null)
                    {
                        object val = key.GetValue(APP_REG_NAME);
                        if (val != null)
                        {
                            string cmd = val.ToString();
                            isSilent = cmd.IndexOf("--silent", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       cmd.IndexOf("--minimized", StringComparison.OrdinalIgnoreCase) >= 0;
                            return true;
                        }
                    }
                }
            }
            catch { }
            return false;
        }

        private void SetRegistryAutoStart(bool enable, bool silent)
        {
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(RUN_REG_KEY, true))
                {
                    if (key != null)
                    {
                        if (enable)
                        {
                            string exePath = Process.GetCurrentProcess().MainModule.FileName;
                            string val = "\"" + exePath + "\"" + (silent ? " --silent" : "");
                            key.SetValue(APP_REG_NAME, val);
                        }
                        else
                        {
                            key.DeleteValue(APP_REG_NAME, false);
                        }
                    }
                }
            }
            catch { }
        }

        private string GetBridgeDataDirectory()
        {
            string configured = Environment.GetEnvironmentVariable("BRIDGE_DATA_DIR");
            return string.IsNullOrWhiteSpace(configured)
                ? System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AntigravityCodexBridge")
                : System.IO.Path.GetFullPath(System.IO.Path.Combine(appDir, configured));
        }

        private string GetUiPreferencePath()
        {
            string dir = GetBridgeDataDirectory();
            if (!Directory.Exists(dir))
            {
                try { Directory.CreateDirectory(dir); } catch { }
            }
            return System.IO.Path.Combine(dir, "ui_preference.json");
        }

        private void LoadUiPreferences()
        {
            try
            {
                string path = GetUiPreferencePath();
                if (File.Exists(path))
                {
                    string content = File.ReadAllText(path);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(content);
                    if (dict != null)
                    {
                        if (dict.ContainsKey("theme"))
                        {
                            string theme = dict["theme"].ToString().ToLower();
                            isDarkMode = (theme == "dark");
                        }
                        if (dict.ContainsKey("closeAction"))
                        {
                            closeAction = dict["closeAction"].ToString().ToLower();
                        }
                        if (dict.ContainsKey("startMinimized"))
                        {
                            startMinimized = Convert.ToBoolean(dict["startMinimized"]);
                        }
                        if (dict.ContainsKey("minimizeOnCodexLaunch"))
                        {
                            minimizeOnCodexLaunch = Convert.ToBoolean(dict["minimizeOnCodexLaunch"]);
                        }
                        if (dict.ContainsKey("showFloatingHud"))
                        {
                            showFloatingHud = Convert.ToBoolean(dict["showFloatingHud"]);
                        }
                        if (dict.ContainsKey("floatingHudX"))
                        {
                            double.TryParse(dict["floatingHudX"].ToString(), out floatingHudX);
                        }
                        if (dict.ContainsKey("floatingHudY"))
                        {
                            double.TryParse(dict["floatingHudY"].ToString(), out floatingHudY);
                        }
                    }
                }
            }
            catch { }

            // Sync with actual registry state
            bool isSilent;
            autoStartBoot = CheckRegistryAutoStart(out isSilent);
            if (autoStartBoot) startMinimized = isSilent;
        }

        private void SaveUiPreferences()
        {
            try
            {
                string path = GetUiPreferencePath();
                Dictionary<string, object> dict = new Dictionary<string, object>();
                dict["theme"] = isDarkMode ? "dark" : "light";
                dict["autoStartBoot"] = autoStartBoot;
                dict["startMinimized"] = startMinimized;
                dict["minimizeOnCodexLaunch"] = minimizeOnCodexLaunch;
                dict["closeAction"] = closeAction;
                dict["showFloatingHud"] = showFloatingHud;
                dict["floatingHudX"] = (floatingHud != null) ? floatingHud.Left : floatingHudX;
                dict["floatingHudY"] = (floatingHud != null) ? floatingHud.Top : floatingHudY;
                dict["savedAt"] = DateTime.UtcNow.ToString("o");
                string json = jsonSerializer.Serialize(dict);
                File.WriteAllText(path, json, Encoding.UTF8);
            }
            catch { }
        }

        private void ToggleTheme()
        {
            isDarkMode = !isDarkMode;
            SaveUiPreferences();
            BuildUI();
            FetchDashboardData();
            if (floatingHud != null)
            {
                floatingHud.ApplyTheme(isDarkMode);
            }
            ShowToast(isDarkMode ? "🌙 已切换为 Slate 深色模式" : "☀️ 已切换为极简浅色模式");
        }

        private void OpenSettingsModal()
        {
            if (chkSettingsAutoStart != null) chkSettingsAutoStart.IsChecked = autoStartBoot;
            if (chkSettingsStartMinimized != null)
            {
                chkSettingsStartMinimized.IsChecked = startMinimized;
                chkSettingsStartMinimized.IsEnabled = autoStartBoot;
            }
            if (chkSettingsMinimizeOnLaunch != null) chkSettingsMinimizeOnLaunch.IsChecked = minimizeOnCodexLaunch;
            if (chkSettingsFloatingHud != null) chkSettingsFloatingHud.IsChecked = showFloatingHud;
            if (rbSettingsCloseTray != null) rbSettingsCloseTray.IsChecked = (closeAction != "exit");
            if (rbSettingsCloseExit != null) rbSettingsCloseExit.IsChecked = (closeAction == "exit");
            if (txtSettingsPort != null) txtSettingsPort.Text = proxyPort.ToString();
            if (txtSettingsCodexPath != null) txtSettingsCodexPath.Text = customCodexPath;

            if (settingsOverlay != null)
            {
                settingsOverlay.Visibility = Visibility.Visible;
                var fadeIn = new System.Windows.Media.Animation.DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(200));
                settingsOverlay.BeginAnimation(UIElement.OpacityProperty, fadeIn);
            }
        }

        private void CloseSettingsModal()
        {
            if (settingsOverlay != null)
            {
                var fadeOut = new System.Windows.Media.Animation.DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(180));
                fadeOut.Completed += (s, e) => settingsOverlay.Visibility = Visibility.Collapsed;
                settingsOverlay.BeginAnimation(UIElement.OpacityProperty, fadeOut);
            }
        }

        private void SaveSettingsFromModal()
        {
            if (isSavingSettings) return;
            bool newAutoStart = chkSettingsAutoStart != null && chkSettingsAutoStart.IsChecked == true;
            bool newStartMinimized = chkSettingsStartMinimized != null && chkSettingsStartMinimized.IsChecked == true;
            bool newMinimizeOnLaunch = chkSettingsMinimizeOnLaunch == null || chkSettingsMinimizeOnLaunch.IsChecked == true;
            string newCloseAction = (rbSettingsCloseExit != null && rbSettingsCloseExit.IsChecked == true) ? "exit" : "tray";
            bool newFloatingHud = chkSettingsFloatingHud != null && chkSettingsFloatingHud.IsChecked == true;
            string requestedHome = txtSettingsCodexPath != null ? txtSettingsCodexPath.Text.Trim() : "";
            var body = new Dictionary<string, object>();
            if (!string.IsNullOrEmpty(requestedHome)) body["codexHome"] = requestedHome;
            string json = jsonSerializer.Serialize(body);
            isSavingSettings = true;
            ShowToast("正在确认并保存设置...");

            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    string response = SendApiRequest("PUT", "api/settings", json);
                    var result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(response);
                    var settings = result != null && result.ContainsKey("settings") ? result["settings"] as Dictionary<string, object> : null;
                    if (settings == null || !settings.ContainsKey("codexHome")) throw new Exception("后台未确认 Codex Home 设置");
                    string confirmedHome = Convert.ToString(settings["codexHome"]);
                    Dispatcher.Invoke((Action)delegate
                    {
                        customCodexPath = confirmedHome;
                        autoStartBoot = newAutoStart;
                        startMinimized = newStartMinimized;
                        minimizeOnCodexLaunch = newMinimizeOnLaunch;
                        closeAction = newCloseAction;
                        if (newFloatingHud != showFloatingHud) ToggleFloatingHud(newFloatingHud);
                        SetRegistryAutoStart(autoStartBoot, startMinimized);
                        SaveUiPreferences();
                        isSavingSettings = false;
                        CloseSettingsModal();
                        ShowToast("⚙️ 设置已保存，后台已确认");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        isSavingSettings = false;
                        ShowToast("⚠️ 保存失败: " + ex.Message);
                    });
                }
            });
        }

        private void CheckForUpdates(bool silentIfLatest = false)
        {
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    string json = SendApiGet("api/version/check");
                    var data = jsonSerializer.Deserialize<Dictionary<string, object>>(json);
                    if (data == null) return;

                    string curVer = data.ContainsKey("currentVersion") ? data["currentVersion"].ToString() : "0.4.1";
                    string latVer = data.ContainsKey("latestVersion") ? data["latestVersion"].ToString() : curVer;
                    bool hasUpdate = data.ContainsKey("hasUpdate") && Convert.ToBoolean(data["hasUpdate"]);
                    string releaseUrl = data.ContainsKey("releaseUrl") ? data["releaseUrl"].ToString() : "https://github.com/yu-hx-tom/antigravity-bridge-codex/releases";
                    string releaseNotes = data.ContainsKey("releaseNotes") ? data["releaseNotes"].ToString() : "";

                    Dispatcher.Invoke((Action)delegate
                    {
                        if (hasUpdate)
                        {
                            string msg = string.Format("🎉 发现新版本 v{0}（当前版本 v{1}）！\n\n更新说明:\n{2}\n\n是否立即前往 GitHub 查看与下载？", latVer, curVer, string.IsNullOrEmpty(releaseNotes) ? "包含功能优化与性能提升" : releaseNotes);
                            var res = MessageBox.Show(msg, "ABC 发现新版本", MessageBoxButton.YesNo, MessageBoxImage.Information);
                            if (res == MessageBoxResult.Yes)
                            {
                                try
                                {
                                    Process.Start(new ProcessStartInfo(releaseUrl) { UseShellExecute = true });
                                }
                                catch { }
                            }
                        }
                        else
                        {
                            if (!silentIfLatest)
                            {
                                ShowToast("✨ 当前已是最新版本 (v" + curVer + ")");
                            }
                        }
                    });
                }
                catch (Exception ex)
                {
                    if (!silentIfLatest)
                    {
                        Dispatcher.Invoke((Action)delegate { ShowToast("检查更新失败: " + ex.Message); });
                    }
                }
            });
        }

        private void ToggleFloatingHud(bool show)
        {
            showFloatingHud = show;
            if (showFloatingHud)
            {
                if (floatingHud == null)
                {
                    floatingHud = new FloatingHudWindow();
                    floatingHud.OpenMainWindowAction = () => ShowAndActivate();
                    floatingHud.OpenSettingsAction = () => { ShowAndActivate(); OpenSettingsModal(); };
                    floatingHud.CloseHudAction = () => ToggleFloatingHud(false);
                    floatingHud.RefreshQuotaAction = RefreshQuota;
                    floatingHud.SelectModelAction = (mId) => OnModelSelected(mId);
                    floatingHud.PositionChangedAction = (x, y) =>
                    {
                        floatingHudX = x;
                        floatingHudY = y;
                        SaveUiPreferences();
                    };

                    if (floatingHudX >= 0 && floatingHudY >= 0)
                    {
                        floatingHud.Left = floatingHudX;
                        floatingHud.Top = floatingHudY;
                    }
                    else
                    {
                        // Default position: Top center of desktop
                        floatingHud.Left = SystemParameters.WorkArea.Left + (SystemParameters.WorkArea.Width - floatingHud.Width) / 2;
                        floatingHud.Top = SystemParameters.WorkArea.Top + 80;
                    }
                }
                floatingHud.ApplyTheme(isDarkMode);
                floatingHud.Show();
                floatingHud.CheckDocking();
            }
            else
            {
                if (floatingHud != null)
                {
                    floatingHud.Hide();
                }
            }

            if (chkSettingsFloatingHud != null) chkSettingsFloatingHud.IsChecked = showFloatingHud;
            if (trayHudMenu != null) trayHudMenu.Text = (showFloatingHud ? "✓ " : "    ") + "桌面额度悬浮窗";
            SaveUiPreferences();
        }

        private void UpdateTrayModelsMenu(List<KeyValuePair<string, string>> models, string currentModel)
        {
            if (trayModelsMenu == null || models == null || models.Count == 0) return;
            try
            {
                trayModelsMenu.DropDownItems.Clear();
                foreach (var item in models)
                {
                    string mId = item.Key;
                    string mName = item.Value;
                    bool isChecked = (mId == currentModel);
                    string menuText = (isChecked ? "✓ " : "    ") + mName;

                    System.Windows.Forms.ToolStripMenuItem mItem = new System.Windows.Forms.ToolStripMenuItem(menuText);
                    mItem.Margin = new System.Windows.Forms.Padding(0, 1, 0, 1);
                    if (isChecked)
                    {
                        mItem.Font = new System.Drawing.Font("Microsoft YaHei UI", 9f, System.Drawing.FontStyle.Bold);
                    }
                    mItem.Click += (s, e) =>
                    {
                        OnModelSelected(mId);
                        trayIcon.ShowBalloonTip(1200, "生效模型已切换", "当前模型: " + mName, System.Windows.Forms.ToolTipIcon.Info);
                    };
                    trayModelsMenu.DropDownItems.Add(mItem);
                }
            }
            catch { }
        }

        private string GetFriendlyModelName(string modelId)
        {
            switch (modelId)
            {
                case "gemini-3.7-flash-high": return "Gemini 3.7 Flash";
                case "gemini-3.6-flash-high": return "Gemini 3.6 Flash";
                case "claude-sonnet-4-6": return "Claude Sonnet 4.6 (Thinking)";
                case "claude-opus-4-6-thinking": return "Claude Opus 4.6 (Thinking)";
                case "gemini-pro-agent": return "Gemini 3.1 Pro (High)";
                case "gemini-3-flash": return "Gemini 3 Flash";
                case "gemini-3-flash-agent": return "Gemini 3.5 Flash (High)";
                case "gemini-3.1-flash-lite": return "Gemini 3.1 Flash Lite";
                case "gemini-3.1-flash-image": return "Gemini 3.1 Flash Image";
                case "gemini-3.1-pro-low": return "Gemini 3.1 Pro (Low)";
                case "gemini-3.5-flash-low": return "Gemini 3.5 Flash (Medium)";
                case "gemini-3.5-flash-extra-low": return "Gemini 3.5 Flash (Low)";
                case "gpt-oss-120b-medium": return "GPT-OSS 120B (Medium)";
                default: return modelId;
            }
        }

        private void ShowAndActivate()
        {
            Show();
            if (WindowState == WindowState.Minimized)
            {
                WindowState = WindowState.Normal;
            }
            Activate();
            Topmost = true;
            Topmost = false;
            Focus();
        }

        protected override void OnSourceInitialized(EventArgs e)
        {
            base.OnSourceInitialized(e);
            HwndSource source = HwndSource.FromHwnd(new WindowInteropHelper(this).Handle);
            if (source != null)
            {
                source.AddHook(WndProc);
            }
        }

        private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (msg == (int)WM_SHOWME && WM_SHOWME != 0)
            {
                ShowAndActivate();
                handled = true;
            }
            return IntPtr.Zero;
        }

        private string GetStateFilePath()
        {
            string dataDir = GetBridgeDataDirectory();
            if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
            return System.IO.Path.Combine(dataDir, "tray_state.flag");
        }

        private bool CheckHasShownTrayTipPersisted()
        {
            try
            {
                string path = GetStateFilePath();
                return File.Exists(path);
            }
            catch { return false; }
        }

        private void MarkTrayTipShownPersisted()
        {
            try
            {
                string path = GetStateFilePath();
                File.WriteAllText(path, "shown");
            }
            catch { }
        }

        private void MainWindow_StateChanged(object sender, EventArgs e)
        {
            if (WindowState == WindowState.Minimized)
            {
                Hide();
                if (!CheckHasShownTrayTipPersisted())
                {
                    MarkTrayTipShownPersisted();
                    trayIcon.ShowBalloonTip(1500, "AntigravityCodexBridge", "程序仍在后台运行，双击托盘图标可重新打开", System.Windows.Forms.ToolTipIcon.Info);
                }
            }
        }

        private void MainWindow_Closing(object sender, System.ComponentModel.CancelEventArgs e)
        {
            if (isExiting) return;
            if (closeAction == "exit")
            {
                e.Cancel = true;
                ExitApplication();
                return;
            }

            e.Cancel = true;
            Hide();
            if (!CheckHasShownTrayTipPersisted())
            {
                MarkTrayTipShownPersisted();
                trayIcon.ShowBalloonTip(1500, "AntigravityCodexBridge", "程序仍在后台运行，双击托盘图标可重新打开", System.Windows.Forms.ToolTipIcon.Info);
            }
        }

        private void ExitApplication()
        {
            if (isExiting) return;
            isExiting = true;
            if (refreshTimer != null) refreshTimer.Stop();
            trayIcon.Visible = false;
            try
            {
                if (floatingHud != null)
                {
                    floatingHud.Hide();
                }
            }
            catch { }
            Hide();

            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    if (!reusingBackendServer) SendApiPost("api/codex/restore", "{\"skipIfInactive\":true}", 8000);
                }
                catch { }

                try
                {
                    if (nodeProcess != null && !nodeProcess.HasExited)
                    {
                        ProcessStartInfo stopTree = new ProcessStartInfo
                        {
                            FileName = "taskkill.exe",
                            Arguments = "/PID " + nodeProcess.Id + " /T /F",
                            CreateNoWindow = true,
                            UseShellExecute = false,
                            WindowStyle = ProcessWindowStyle.Hidden
                        };
                        using (Process stopProcess = Process.Start(stopTree))
                        {
                            stopProcess.WaitForExit(1500);
                        }
                    }
                }
                catch { }

                Dispatcher.BeginInvoke((Action)delegate
                {
                    System.Windows.Application.Current.Shutdown();
                });
            });
        }

        private static bool IsMatchingBackend(string response, string dataDirectory)
        {
            try
            {
                var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(response);
                var app = data != null && data.ContainsKey("app") ? data["app"] as Dictionary<string, object> : null;
                var paths = data != null && data.ContainsKey("paths") ? data["paths"] as Dictionary<string, object> : null;
                return app != null && app.ContainsKey("name") && Convert.ToString(app["name"]) == "Antigravity Codex Bridge"
                    && paths != null && paths.ContainsKey("dataDir")
                    && string.Equals(System.IO.Path.GetFullPath(Convert.ToString(paths["dataDir"])).TrimEnd('\\', '/'),
                        System.IO.Path.GetFullPath(dataDirectory).TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        private string FindNodeExecutablePath()
        {
            string[] candidates = new string[]
            {
                System.IO.Path.Combine(appDir, "node.exe"),
                "D:\\WeGameApps\\node\\node.exe",
                "C:\\Program Files\\nodejs\\node.exe",
                "C:\\Program Files (x86)\\nodejs\\node.exe",
                System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "node", "node.exe")
            };

            foreach (string c in candidates)
            {
                if (File.Exists(c)) return c;
            }

            return "node.exe";
        }

        private void StartBackendServer()
        {
            try
            {
                if (!string.IsNullOrEmpty(backendStartupError)) throw new Exception(backendStartupError);
                foreach (IPEndPoint listener in System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
                {
                    if (listener.Port != proxyPort || !(IPAddress.Loopback.Equals(listener.Address)
                        || IPAddress.Any.Equals(listener.Address) || IPAddress.IPv6Any.Equals(listener.Address))) continue;
                    bool matches = false;
                    LoadBridgeKey();
                    if (!string.IsNullOrEmpty(bridgeKey))
                    {
                        try { matches = IsMatchingBackend(SendApiGet("api/dashboard", 3000), GetBridgeDataDirectory()); }
                        catch { }
                    }
                    if (!matches) throw new Exception("端口 " + proxyPort + " 已被占用，且不是当前数据目录的已验证 Bridge；请关闭占用程序或设置 BRIDGE_PORT 后重启。");
                    reusingBackendServer = true;
                    ShowToast("已连接现有 Bridge；退出窗口不会停止共享服务");
                    return;
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = FindNodeExecutablePath();
                psi.Arguments = "server.mjs";
                psi.WorkingDirectory = appDir;
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.EnvironmentVariables["BRIDGE_NO_OPEN"] = "1";

                nodeProcess = Process.Start(psi);
            }
            catch (Exception ex)
            {
                backendStartupError = "启动服务失败: " + ex.Message;
                txtTopStatus.Text = backendStartupError;
                ShowToast(backendStartupError);
            }
        }

        private void LoadBridgeKey()
        {
            try
            {
                string settingsPath = System.IO.Path.Combine(GetBridgeDataDirectory(), "settings.json");
                if (File.Exists(settingsPath))
                {
                    string content = File.ReadAllText(settingsPath);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(content);
                    if (dict != null && dict.ContainsKey("uiKey"))
                    {
                        bridgeKey = dict["uiKey"].ToString();
                    }
                }
            }
            catch { }
        }

        private string ExtractApiError(string json)
        {
            if (string.IsNullOrWhiteSpace(json)) return null;
            try
            {
                var obj = jsonSerializer.Deserialize<Dictionary<string, object>>(json);
                if (obj != null)
                {
                    if (obj.ContainsKey("error") && obj["error"] != null) return obj["error"].ToString();
                    if (obj.ContainsKey("message") && obj["message"] != null) return obj["message"].ToString();
                }
            }
            catch { }
            return json;
        }

        private bool? ReadNullableBool(Dictionary<string, object> item, string key)
        {
            if (item == null || !item.ContainsKey(key) || item[key] == null) return null;
            try
            {
                return Convert.ToBoolean(item[key]);
            }
            catch
            {
                return null;
            }
        }

        private string SendApiGet(string endpoint, int timeoutMs = 5000)
        {
            if (!string.IsNullOrEmpty(backendStartupError)) throw new Exception(backendStartupError);
            if (string.IsNullOrEmpty(bridgeKey)) LoadBridgeKey();
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(apiUrl + endpoint.TrimStart('/'));
            req.Method = "GET";
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            if (!string.IsNullOrEmpty(bridgeKey)) req.Headers["X-Bridge-Key"] = bridgeKey;

            try
            {
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (WebException webEx)
            {
                int statusCode = 0;
                string body = "";
                HttpWebResponse resp = webEx.Response as HttpWebResponse;
                if (resp != null)
                {
                    statusCode = (int)resp.StatusCode;
                    using (Stream stream = resp.GetResponseStream())
                    using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        body = reader.ReadToEnd();
                    }
                }
                string message = ExtractApiError(body);
                if (string.IsNullOrWhiteSpace(message)) message = string.Format("API GET 请求失败 (HTTP {0})", statusCode);
                throw new ApiRequestException(message, statusCode, body, webEx);
            }
        }

        private string SendApiPost(string endpoint, string jsonBody = "{}", int timeoutMs = 15000)
        {
            return SendApiRequest("POST", endpoint, jsonBody, timeoutMs);
        }

        private string SendApiRequest(string method, string endpoint, string jsonBody = "{}", int timeoutMs = 15000)
        {
            if (!string.IsNullOrEmpty(backendStartupError)) throw new Exception(backendStartupError);
            if (string.IsNullOrEmpty(bridgeKey)) LoadBridgeKey();
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(apiUrl + endpoint.TrimStart('/'));
            req.Method = method;
            req.ContentType = "application/json";
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            if (!string.IsNullOrEmpty(bridgeKey)) req.Headers["X-Bridge-Key"] = bridgeKey;
            byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
            req.ContentLength = bytes.Length;
            using (Stream os = req.GetRequestStream())
            {
                os.Write(bytes, 0, bytes.Length);
            }
            try
            {
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (WebException webEx)
            {
                int statusCode = 0;
                string body = "";
                HttpWebResponse resp = webEx.Response as HttpWebResponse;
                if (resp != null)
                {
                    statusCode = (int)resp.StatusCode;
                    using (Stream stream = resp.GetResponseStream())
                    using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        body = reader.ReadToEnd();
                    }
                }
                string message = ExtractApiError(body);
                if (string.IsNullOrWhiteSpace(message)) message = string.Format("API {0} 请求失败 (HTTP {1})", method, statusCode);
                throw new ApiRequestException(message, statusCode, body, webEx);
            }
        }

        private void FetchDashboardData()
        {
            if (!string.IsNullOrEmpty(backendStartupError)) return;
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    string json = SendApiGet("api/dashboard");
                    var data = jsonSerializer.Deserialize<Dictionary<string, object>>(json);
                    Dispatcher.Invoke((Action)delegate { UpdateUiFromData(data); });
                }
                catch
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        dotTopStatus.Fill = new SolidColorBrush(ColRed);
                        txtTopStatus.Text = "等待本地服务连接...";
                    });
                }
            });
        }

        private void UpdateUiFromData(Dictionary<string, object> data)
        {
            if (data == null) return;

            // Proxy State
            var proxy = data.ContainsKey("proxy") ? data["proxy"] as Dictionary<string, object> : null;
            bool isOnline = proxy != null && proxy.ContainsKey("running") && Convert.ToBoolean(proxy["running"]);
            isCoreRunning = isOnline;

            dotTopStatus.Fill = isOnline ? new SolidColorBrush(ColGreen) : new SolidColorBrush(ColRed);
            txtTopStatus.Text = isOnline ? "核心服务在线 (127.0.0.1:" + proxyPort + ")" : "核心服务离线";
            btnToggleCore.Content = isOnline ? "停止服务" : "启动服务";
            txtMetricCore.Text = isOnline ? "ON" : "OFF";
            txtMetricCore.Foreground = isOnline ? new SolidColorBrush(ColGreen) : new SolidColorBrush(ColRed);

            // Codex Takeover
            var codex = data.ContainsKey("codex") ? data["codex"] as Dictionary<string, object> : null;
            bool isCodexActive = codex != null && codex.ContainsKey("active") && Convert.ToBoolean(codex["active"]);
            refreshTimer.Interval = isCodexActive ? TimeSpan.FromMilliseconds(1000) : TimeSpan.FromMilliseconds(2500);
            if (isCodexActive)
            {
                badgeMode.Background = new SolidColorBrush(ColPrimaryLight);
                badgeMode.BorderBrush = new SolidColorBrush(ColPrimary);
                txtMode.Text = "⚡ Antigravity 接管中";
                txtMode.Foreground = new SolidColorBrush(ColPrimary);
            }
            else
            {
                badgeMode.Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(40, 245, 158, 11));
                badgeMode.BorderBrush = new SolidColorBrush(ColAmber);
                txtMode.Text = "🔒 官方原生模式";
                txtMode.Foreground = new SolidColorBrush(isDarkMode ? ColAmber : System.Windows.Media.Color.FromRgb(180, 83, 9));
            }

            // Settings & Round-Robin Mode
            var settings = data.ContainsKey("settings") ? data["settings"] as Dictionary<string, object> : null;
            string currentModel = settings != null && settings.ContainsKey("defaultModel") ? settings["defaultModel"].ToString() : "gemini-3.7-flash-high";

            if (settings != null)
            {
                if (settings.ContainsKey("codexHome")) customCodexPath = Convert.ToString(settings["codexHome"]);
                if (settings.ContainsKey("autoRoundRobin"))
                {
                    autoRoundRobin = Convert.ToBoolean(settings["autoRoundRobin"]);
                }
                if (settings.ContainsKey("activeAccountId") && settings["activeAccountId"] != null)
                {
                    activeAccountId = settings["activeAccountId"].ToString();
                }
            }
            UpdateRoundRobinButtonUI();

            // Accounts List & Quota for Floating HUD
            var accounts = data.ContainsKey("accounts") ? data["accounts"] as ArrayList : null;
            txtMetricAccounts.Text = accounts != null ? accounts.Count.ToString() : "0";

            string friendlyModel = GetFriendlyModelName(currentModel);
            if (autoRoundRobin)
            {
                int accountCount = accounts != null ? accounts.Count : 0;
                txtMetricRouting.Text = "自动轮询";
                txtMetricRoutingDetail.Text = string.Format("{0} 个账号 · {1}", accountCount, friendlyModel);
                txtMetricRouting.ToolTip = "所有可用账号由 Bridge 自动轮询，模型：" + friendlyModel;
            }
            else
            {
                string accountLabel = "固定账号";
                Dictionary<string, object> activeAccount = null;
                if (accounts != null)
                {
                    for (int i = 0; i < accounts.Count; i++)
                    {
                        var account = accounts[i] as Dictionary<string, object>;
                        if (account == null) continue;
                        string id = account.ContainsKey("id") ? account["id"].ToString() : "";
                        string email = account.ContainsKey("email") ? account["email"].ToString() : "";
                        string name = account.ContainsKey("name") ? account["name"].ToString() : "";
                        if (id == activeAccountId || email == activeAccountId || name == activeAccountId || (string.IsNullOrEmpty(activeAccountId) && i == 0))
                        {
                            activeAccount = account;
                            accountLabel = "账号 #" + (i + 1).ToString();
                            break;
                        }
                    }
                }

                Dictionary<string, object> binding = null;
                var accountProxies = settings != null && settings.ContainsKey("accountProxies") ? settings["accountProxies"] as Dictionary<string, object> : null;
                if (accountProxies != null)
                {
                    var keys = new List<string>();
                    if (!string.IsNullOrEmpty(activeAccountId)) keys.Add(activeAccountId);
                    if (activeAccount != null)
                    {
                        foreach (string keyName in new[] { "email", "id", "name" })
                        {
                            if (activeAccount.ContainsKey(keyName) && activeAccount[keyName] != null) keys.Add(activeAccount[keyName].ToString());
                        }
                    }
                    foreach (string key in keys)
                    {
                        if (accountProxies.ContainsKey(key))
                        {
                            binding = accountProxies[key] as Dictionary<string, object>;
                            if (binding != null) break;
                        }
                    }
                }

                string routeName = binding != null && binding.ContainsKey("name") ? binding["name"].ToString() : "未绑定出口";
                string routePort = binding != null && binding.ContainsKey("port") ? binding["port"].ToString() : "--";
                txtMetricRouting.Text = accountLabel;
                txtMetricRoutingDetail.Text = string.Format("{0} · {1}", routeName, routePort == "--" ? friendlyModel : "端口 " + routePort);
                txtMetricRouting.ToolTip = string.Format("{0}\n模型：{1}\n出口：{2}\n端口：{3}", accountLabel, friendlyModel, routeName, routePort);
            }
            txtMetricRouting.Foreground = new SolidColorBrush(ColPrimary);

            var network = data.ContainsKey("network") ? data["network"] as Dictionary<string, object> : null;
            int channelCapacity = network != null && network.ContainsKey("capacity") ? Convert.ToInt32(network["capacity"]) : 5;
            int configuredChannels = network != null && network.ContainsKey("configured") ? Convert.ToInt32(network["configured"]) : 0;
            int listeningChannels = network != null && network.ContainsKey("listening") ? Convert.ToInt32(network["listening"]) : 0;
            int failedChannels = network != null && network.ContainsKey("failed") ? Convert.ToInt32(network["failed"]) : 0;
            txtMetricChannels.Text = string.Format("{0} / {1}", configuredChannels, channelCapacity);
            if (configuredChannels == 0)
            {
                txtMetricChannelsDetail.Text = "尚未建立独立通道";
                txtMetricChannels.Foreground = new SolidColorBrush(ColTextMuted);
            }
            else if (failedChannels == 0)
            {
                txtMetricChannelsDetail.Text = listeningChannels + " 个端口正常监听";
                txtMetricChannels.Foreground = new SolidColorBrush(ColGreen);
            }
            else
            {
                txtMetricChannelsDetail.Text = string.Format("{0} 正常 · {1} 异常", listeningChannels, failedChannels);
                txtMetricChannels.Foreground = new SolidColorBrush(ColRed);
            }
            txtMetricChannels.ToolTip = txtMetricChannelsDetail.Text + "；点击代理配置可查看各端口绑定";

            int hud5h = -1;
            int hudWeekly = -1;
            if (accounts != null && accounts.Count > 0)
            {
                for (int i = 0; i < accounts.Count; i++)
                {
                    var acc = accounts[i] as Dictionary<string, object>;
                    if (acc == null) continue;
                    string email = acc.ContainsKey("email") ? acc["email"].ToString() : "";
                    string accId = acc.ContainsKey("id") ? acc["id"].ToString() : email;
                    bool isActive = (accId == activeAccountId || email == activeAccountId || (string.IsNullOrEmpty(activeAccountId) && i == 0));
                    if (isActive)
                    {
                        var quota = acc.ContainsKey("quota") ? acc["quota"] as Dictionary<string, object> : null;
                        var summary = quota != null && quota.ContainsKey("summary") ? quota["summary"] as Dictionary<string, object>
                            : (quota != null && quota.ContainsKey("quota_summary") ? quota["quota_summary"] as Dictionary<string, object>
                            : (quota != null && quota.ContainsKey("quotaSummary") ? quota["quotaSummary"] as Dictionary<string, object> : null));
                        var qGroups = summary != null && summary.ContainsKey("groups") ? summary["groups"] as IEnumerable : null;
                        if (qGroups != null)
                        {
                            foreach (var gObj in qGroups)
                            {
                                var g = gObj as Dictionary<string, object>;
                                if (g == null) continue;
                                string gName = g.ContainsKey("displayName") ? g["displayName"].ToString() : "";
                                var buckets = g.ContainsKey("buckets") ? g["buckets"] as IEnumerable : null;
                                if (buckets != null && (gName.IndexOf("Gemini", StringComparison.OrdinalIgnoreCase) >= 0 || hud5h < 0))
                                {
                                    foreach (var bObj in buckets)
                                    {
                                        var b = bObj as Dictionary<string, object>;
                                        if (b == null) continue;
                                        string w = b.ContainsKey("window") ? b["window"].ToString() : (b.ContainsKey("bucketId") ? b["bucketId"].ToString() : "");
                                        double frac = 1.0;
                                        if (b.ContainsKey("remainingFraction") && b["remainingFraction"] != null)
                                        {
                                            double.TryParse(b["remainingFraction"].ToString(), out frac);
                                        }
                                        if (w.Contains("5h") || w.Contains("five")) hud5h = (int)Math.Round(frac * 100);
                                        else if (w.Contains("week")) hudWeekly = (int)Math.Round(frac * 100);
                                    }
                                }
                            }
                        }
                        break;
                    }
                }
            }

            // Low Quota Alert & Failover Toast Notifications
            if (hud5h >= 0 && hud5h <= 15 && lastAlerted5hQuota > 15)
            {
                if (trayIcon != null)
                {
                    trayIcon.ShowBalloonTip(3500, "ABC 额度紧张预警", string.Format("当前生效账号的 5 小时可用额度仅剩 {0}%，建议切换备用账号或稍作休息。", hud5h), System.Windows.Forms.ToolTipIcon.Warning);
                }
                lastAlerted5hQuota = hud5h;
            }
            else if (hud5h > 25)
            {
                lastAlerted5hQuota = 100;
            }

            if (!string.IsNullOrEmpty(lastActiveAccountId) && !string.IsNullOrEmpty(activeAccountId) && lastActiveAccountId != activeAccountId && autoRoundRobin)
            {
                if (trayIcon != null)
                {
                    trayIcon.ShowBalloonTip(2500, "ABC 自动轮询调度", "已自动故障转移切换至账号: " + activeAccountId, System.Windows.Forms.ToolTipIcon.Info);
                }
            }
            lastActiveAccountId = activeAccountId;

            if (floatingHud != null && floatingHud.IsVisible)
            {
                floatingHud.UpdateQuota(hud5h);
            }

            // Models
            var models = data.ContainsKey("models") ? data["models"] as ArrayList : null;

            if (models != null && models.Count > 0)
            {
                List<KeyValuePair<string, string>> modelList = new List<KeyValuePair<string, string>>();
                foreach (var mObj in models)
                {
                    var mDict = mObj as Dictionary<string, object>;
                    if (mDict == null) continue;
                    string id = mDict.ContainsKey("id") ? mDict["id"].ToString() : "";
                    string displayName = GetFriendlyModelName(id);
                    modelList.Add(new KeyValuePair<string, string>(id, displayName));
                }
                modelPicker.SetModels(modelList, currentModel);
                UpdateTrayModelsMenu(modelList, currentModel);
                if (floatingHud != null)
                {
                    floatingHud.UpdateModelsMenu(modelList, currentModel);
                }
            }

            RenderAccountsList(accounts);
        }

        private void UpdateRoundRobinButtonUI()
        {
            if (btnToggleRoundRobin == null) return;
            if (autoRoundRobin)
            {
                btnToggleRoundRobin.Background = new SolidColorBrush(ColPrimaryLight);
                btnToggleRoundRobin.Foreground = new SolidColorBrush(ColPrimaryDark);
                btnToggleRoundRobin.Content = "🔄 自动轮询: 开启";
                btnToggleRoundRobin.ToolTip = "多账号自动轮询与 429 智能故障转移已启用。点击可切换为手动指定账号模式。";
            }
            else
            {
                btnToggleRoundRobin.Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(40, 245, 158, 11));
                btnToggleRoundRobin.Foreground = new SolidColorBrush(isDarkMode ? ColAmber : System.Windows.Media.Color.FromRgb(180, 83, 9));
                btnToggleRoundRobin.Content = "🎯 手动指定: 开启";
                btnToggleRoundRobin.ToolTip = "当前为手动指定账号模式，仅选中的单账号处理请求。点击可切换回自动轮询。";
            }
        }

        private void ToggleRoundRobinMode()
        {
            btnToggleRoundRobin.IsEnabled = false;
            bool nextMode = !autoRoundRobin;
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost("api/accounts/mode", "{\"autoRoundRobin\":" + (nextMode ? "true" : "false") + "}");
                    Dispatcher.Invoke((Action)delegate
                    {
                        btnToggleRoundRobin.IsEnabled = true;
                        FetchDashboardData();
                        ShowToast(nextMode ? "🔄 已开启多账号自动轮询调度" : "🎯 已切换为手动指定单账号模式");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        btnToggleRoundRobin.IsEnabled = true;
                        MessageBox.Show("切换调度模式失败: " + ex.Message, "AntigravityCodexBridge");
                    });
                }
            });
        }

        private void SelectActiveAccount(string accountId, string email)
        {
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost("api/accounts/select", "{\"accountId\":\"" + accountId + "\"}");
                    Dispatcher.Invoke((Action)delegate
                    {
                        FetchDashboardData();
                        ShowToast("✓ 账号已切换为: " + email);
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate { MessageBox.Show("切换指定生效账号失败: " + ex.Message, "AntigravityCodexBridge"); });
                }
            });
        }

        private void DeleteAccount(string name, string email)
        {
            MessageBoxResult result = MessageBox.Show(
                "确定要从本地移除账号 [" + email + "] 吗？\n\n移除后该凭据文件将被删除，不再参与轮询与额度展示。",
                "移除账号确认",
                MessageBoxButton.YesNo,
                MessageBoxImage.Question
            );
            if (result != MessageBoxResult.Yes) return;

            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost("api/account/delete", "{\"name\":\"" + name + "\"}");
                    Dispatcher.Invoke((Action)delegate
                    {
                        ShowToast("✓ 账号已从本地成功移除: " + email);
                        FetchDashboardData();
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        ShowToast("⚠️ 移除账号失败: " + ex.Message);
                    });
                }
            });
        }

        private void RenderAccountsList(ArrayList accounts)
        {
            panelAccounts.Children.Clear();

            if (accounts == null || accounts.Count == 0)
            {
                Border emptyCard = new Border
                {
                    Background = new SolidColorBrush(ColCard),
                    BorderBrush = new SolidColorBrush(ColBorder),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(12),
                    Padding = new Thickness(24)
                };
                emptyCard.Child = new TextBlock
                {
                    Text = "尚未登录 Google 账号，点击右上角【+ 登录 Google 账号】完成授权后即可开始使用。",
                    Foreground = new SolidColorBrush(ColTextMuted),
                    FontSize = 12.5,
                    HorizontalAlignment = HorizontalAlignment.Center
                };
                panelAccounts.Children.Add(emptyCard);
                return;
            }

            bool isTwoColumns = accounts.Count > 1;
            Grid accGrid = new Grid();
            if (isTwoColumns)
            {
                accGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                accGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            }
            else
            {
                accGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            }

            for (int i = 0; i < accounts.Count; i++)
            {
                var acc = accounts[i] as Dictionary<string, object>;
                if (acc == null) continue;

                string email = acc.ContainsKey("email") ? acc["email"].ToString() : (acc.ContainsKey("name") ? acc["name"].ToString() : "Google User");
                string accId = acc.ContainsKey("id") ? acc["id"].ToString() : (acc.ContainsKey("name") ? acc["name"].ToString() : email);

                bool isThisAccountActive = (accId == activeAccountId || email == activeAccountId || (string.IsNullOrEmpty(activeAccountId) && i == 0));
                Border card = BuildAccountCard(acc, accId, email, i, isThisAccountActive, autoRoundRobin);

                if (isTwoColumns)
                {
                    int col = i % 2;
                    int row = i / 2;
                    while (accGrid.RowDefinitions.Count <= row)
                    {
                        accGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                    }
                    card.Margin = new Thickness(col == 0 ? 0 : 4, 0, col == 1 ? 0 : 4, 8);
                    Grid.SetColumn(card, col);
                    Grid.SetRow(card, row);
                    accGrid.Children.Add(card);
                }
                else
                {
                    card.Margin = new Thickness(0, 0, 0, 8);
                    Grid.SetColumn(card, 0);
                    accGrid.Children.Add(card);
                }
            }

            panelAccounts.Children.Add(accGrid);
        }

        private Border BuildAccountCard(Dictionary<string, object> acc, string accId, string email, int index, bool isThisAccountActive, bool autoRoundRobin)
        {
            string capturedId = accId;
            string capturedEmail = email;
            bool isClickable = (!isThisAccountActive || autoRoundRobin);

            Border card = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = (!autoRoundRobin && isThisAccountActive) ? new SolidColorBrush(ColPrimary) : new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness((!autoRoundRobin && isThisAccountActive) ? 1.8 : 1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(12, 10, 12, 10)
            };

            if (isClickable)
            {
                card.Cursor = Cursors.Hand;
                card.MouseEnter += (s, e) =>
                {
                    card.BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromRgb(147, 197, 253));
                    card.Background = new SolidColorBrush(isDarkMode ? System.Windows.Media.Color.FromRgb(26, 36, 56) : System.Windows.Media.Color.FromRgb(248, 250, 252));
                };
                card.MouseLeave += (s, e) =>
                {
                    card.BorderBrush = (!autoRoundRobin && isThisAccountActive) ? new SolidColorBrush(ColPrimary) : new SolidColorBrush(ColBorder);
                    card.Background = new SolidColorBrush(ColCard);
                };
                card.MouseLeftButtonUp += (s, e) =>
                {
                    SelectActiveAccount(capturedId, capturedEmail);
                };
            }

            StackPanel cardStack = new StackPanel();

            string status = acc.ContainsKey("status") ? acc["status"].ToString() : "";
            string statusMessage = acc.ContainsKey("statusMessage") ? acc["statusMessage"].ToString() : "";
            string health = acc.ContainsKey("health") ? acc["health"].ToString() : status;
            bool isReauthNeeded = health == "reauth" || status == "reauth";

            // 1. Top Header Row (Avatar, Email, Status Dot, Active Pill, Delete Button)
            Grid headerGrid = new Grid { Margin = new Thickness(0, 0, 0, 8) };
            headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel userLeft = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            Border avatar = new Border
            {
                Width = 24,
                Height = 24,
                CornerRadius = new CornerRadius(12),
                Background = isReauthNeeded ? new SolidColorBrush(System.Windows.Media.Color.FromArgb(40, 239, 68, 68)) : new SolidColorBrush(ColPrimaryLight),
                BorderBrush = isReauthNeeded ? new SolidColorBrush(ColRed) : new SolidColorBrush(ColPrimary),
                BorderThickness = new Thickness(1),
                Margin = new Thickness(0, 0, 6, 0)
            };
            avatar.Child = new TextBlock
            {
                Text = (string.IsNullOrEmpty(email) ? "G" : email.Substring(0, 1).ToUpper()),
                FontWeight = FontWeights.Bold,
                FontSize = 11.5,
                Foreground = isReauthNeeded ? new SolidColorBrush(ColRed) : new SolidColorBrush(ColPrimary),
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            userLeft.Children.Add(avatar);

            TextBlock txtEmail = new TextBlock
            {
                Text = email,
                FontWeight = FontWeights.Bold,
                FontSize = 12,
                Foreground = new SolidColorBrush(ColTextMain),
                MaxWidth = 175,
                TextTrimming = TextTrimming.CharacterEllipsis,
                VerticalAlignment = VerticalAlignment.Center
            };
            userLeft.Children.Add(txtEmail);

            TextBlock statusTxt = new TextBlock
            {
                Text = isReauthNeeded ? "● 需重登" : (health == "cooldown" ? "● 429冷却" : (health == "disabled" ? "● 停用" : "● 就绪")),
                FontSize = 9.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = isReauthNeeded ? new SolidColorBrush(ColRed) : (health == "cooldown" ? new SolidColorBrush(ColAmber) : (health == "disabled" ? new SolidColorBrush(ColTextMuted) : new SolidColorBrush(ColGreen))),
                Margin = new Thickness(6, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            userLeft.Children.Add(statusTxt);

            string proxyDisplay = "";
            if (acc.ContainsKey("assignedProxy") && acc["assignedProxy"] != null)
            {
                var ap = acc["assignedProxy"] as Dictionary<string, object>;
                if (ap != null)
                {
                    string pName = ap.ContainsKey("name") ? ap["name"].ToString() : "";
                    string pPort = ap.ContainsKey("port") ? ap["port"].ToString() : "";
                    if (!string.IsNullOrEmpty(pPort) && pPort != "0")
                        proxyDisplay = string.Format("🌐 {0} · {1}", pPort, string.IsNullOrEmpty(pName) ? "专属通道" : pName);
                    else if (!string.IsNullOrEmpty(pName))
                        proxyDisplay = string.Format("🌐 {0}", pName);
                }
            }
            if (string.IsNullOrEmpty(proxyDisplay) && acc.ContainsKey("proxyDisplay") && acc["proxyDisplay"] != null)
            {
                proxyDisplay = acc["proxyDisplay"].ToString();
            }
            if (string.IsNullOrEmpty(proxyDisplay))
            {
                proxyDisplay = "🌐 默认网络";
            }

            Border proxyPill = new Border
            {
                Background = new SolidColorBrush(isDarkMode ? System.Windows.Media.Color.FromArgb(30, 59, 130, 246) : System.Windows.Media.Color.FromArgb(20, 37, 99, 235)),
                BorderBrush = new SolidColorBrush(isDarkMode ? System.Windows.Media.Color.FromArgb(80, 59, 130, 246) : System.Windows.Media.Color.FromArgb(60, 37, 99, 235)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(6, 2, 6, 2),
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            proxyPill.Child = new TextBlock
            {
                Text = proxyDisplay,
                FontSize = 9.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(ColPrimaryDark)
            };
            userLeft.Children.Add(proxyPill);
            Grid.SetColumn(userLeft, 0);
            headerGrid.Children.Add(userLeft);

            // Right actions in Header
            StackPanel userRight = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            if (autoRoundRobin)
            {
                Border pillAuto = new Border
                {
                    Background = isReauthNeeded ? new SolidColorBrush(System.Windows.Media.Color.FromArgb(20, 239, 68, 68)) : new SolidColorBrush(ColPrimaryLight),
                    CornerRadius = new CornerRadius(5),
                    Padding = new Thickness(6, 2, 6, 2)
                };
                pillAuto.Child = new TextBlock
                {
                    Text = isReauthNeeded ? "⚠️ 跳过轮询" : "🔄 自动轮询",
                    FontSize = 9.5,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = isReauthNeeded ? new SolidColorBrush(ColRed) : new SolidColorBrush(ColPrimary)
                };
                userRight.Children.Add(pillAuto);
            }
            else
            {
                if (isThisAccountActive)
                {
                    Border pillActive = new Border
                    {
                        Background = new SolidColorBrush(ColPrimaryLight),
                        BorderBrush = new SolidColorBrush(ColPrimary),
                        BorderThickness = new Thickness(1),
                        CornerRadius = new CornerRadius(5),
                        Padding = new Thickness(6, 2, 6, 2)
                    };
                    pillActive.Child = new TextBlock { Text = "⭐ 生效中", FontSize = 9.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColPrimaryDark) };
                    userRight.Children.Add(pillActive);
                }
                else
                {
                    Border pillIdle = new Border
                    {
                        Background = new SolidColorBrush(ColCardMuted),
                        BorderBrush = new SolidColorBrush(ColBorder),
                        BorderThickness = new Thickness(1),
                        CornerRadius = new CornerRadius(5),
                        Padding = new Thickness(6, 2, 6, 2)
                    };
                    pillIdle.Child = new TextBlock { Text = "👉 指定", FontSize = 9.5, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMuted) };
                    userRight.Children.Add(pillIdle);
                }
            }

            Button btnDeleteAcc = new Button
            {
                Content = "🗑️",
                FontSize = 10.5,
                Foreground = new SolidColorBrush(ColTextMuted),
                Background = System.Windows.Media.Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand,
                Margin = new Thickness(6, 0, 0, 0),
                Padding = new Thickness(3, 1, 3, 1),
                VerticalAlignment = VerticalAlignment.Center,
                ToolTip = "移除此账号凭据"
            };
            btnDeleteAcc.MouseEnter += (s, e) => { btnDeleteAcc.Foreground = new SolidColorBrush(ColRed); };
            btnDeleteAcc.MouseLeave += (s, e) => { btnDeleteAcc.Foreground = new SolidColorBrush(ColTextMuted); };
            btnDeleteAcc.Click += (s, e) =>
            {
                e.Handled = true;
                DeleteAccount(capturedId, capturedEmail);
            };
            userRight.Children.Add(btnDeleteAcc);
            Grid.SetColumn(userRight, 1);
            headerGrid.Children.Add(userRight);

            cardStack.Children.Add(headerGrid);

            // 2. Bottom Quota Section
            if (isReauthNeeded)
            {
                Border reauthBox = new Border
                {
                    Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(20, 239, 68, 68)),
                    BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(80, 239, 68, 68)),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(12, 8, 12, 8)
                };
                Grid rGrid = new Grid();
                rGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                rGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                TextBlock rTitle = new TextBlock
                {
                    Text = "⚠️ 凭据已失效，请点击右侧重新授权",
                    FontSize = 11,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = new SolidColorBrush(ColRed),
                    VerticalAlignment = VerticalAlignment.Center
                };
                Grid.SetColumn(rTitle, 0);
                rGrid.Children.Add(rTitle);

                Button btnReauth = CreateButton("🔑 重登", ColRed, System.Windows.Media.Brushes.White, 11, true);
                btnReauth.Padding = new Thickness(10, 4, 10, 4);
                btnReauth.Click += (s, e) => StartOAuthLogin();
                Grid.SetColumn(btnReauth, 1);
                rGrid.Children.Add(btnReauth);

                reauthBox.Child = rGrid;
                cardStack.Children.Add(reauthBox);
            }
            else
            {
                var quota = acc.ContainsKey("quota") ? acc["quota"] as Dictionary<string, object> : null;
                var summary = quota != null && quota.ContainsKey("summary") ? quota["summary"] as Dictionary<string, object>
                    : (quota != null && quota.ContainsKey("quota_summary") ? quota["quota_summary"] as Dictionary<string, object>
                    : (quota != null && quota.ContainsKey("quotaSummary") ? quota["quotaSummary"] as Dictionary<string, object> : null));
                var qGroups = summary != null && summary.ContainsKey("groups") ? summary["groups"] as IEnumerable : null;
                var qModels = quota != null && quota.ContainsKey("models") ? quota["models"] as IEnumerable : null;

                int geminiFiveHour = 100;
                string geminiFiveHourReset = "5小时周期重置";
                int geminiWeekly = 100;
                string geminiWeeklyReset = "周度周期重置";

                int claudeFiveHour = 100;
                string claudeFiveHourReset = "5小时周期重置";
                int claudeWeekly = 100;
                string claudeWeeklyReset = "周度周期重置";

                bool parsedFromSummary = false;
                if (qGroups != null)
                {
                    foreach (var gObj in qGroups)
                    {
                        var g = gObj as Dictionary<string, object>;
                        if (g == null) continue;
                        string gName = g.ContainsKey("displayName") ? g["displayName"].ToString() : "";
                        var buckets = g.ContainsKey("buckets") ? g["buckets"] as IEnumerable : null;
                        if (buckets == null) continue;

                        parsedFromSummary = true;
                        bool isGeminiGroup = gName.IndexOf("Gemini", StringComparison.OrdinalIgnoreCase) >= 0;
                        bool isClaudeGroup = gName.IndexOf("Claude", StringComparison.OrdinalIgnoreCase) >= 0 || gName.IndexOf("3p", StringComparison.OrdinalIgnoreCase) >= 0;

                        foreach (var bObj in buckets)
                        {
                            var b = bObj as Dictionary<string, object>;
                            if (b == null) continue;
                            string w = b.ContainsKey("window") ? b["window"].ToString() : (b.ContainsKey("bucketId") ? b["bucketId"].ToString() : "");
                            double frac = 1.0;
                            if (b.ContainsKey("remainingFraction") && b["remainingFraction"] != null)
                            {
                                double.TryParse(b["remainingFraction"].ToString(), out frac);
                            }
                            string rawReset = b.ContainsKey("resetTime") && b["resetTime"] != null ? b["resetTime"].ToString() : "";
                            string formattedReset = !string.IsNullOrEmpty(rawReset) ? FormatResetTime(rawReset) : "";

                            if (isGeminiGroup)
                            {
                                if (w.Contains("5h") || w.Contains("five"))
                                {
                                    geminiFiveHour = (int)Math.Round(frac * 100);
                                    if (!string.IsNullOrEmpty(formattedReset)) geminiFiveHourReset = formattedReset;
                                }
                                else if (w.Contains("week"))
                                {
                                    geminiWeekly = (int)Math.Round(frac * 100);
                                    if (!string.IsNullOrEmpty(formattedReset)) geminiWeeklyReset = formattedReset;
                                }
                            }
                            else if (isClaudeGroup)
                            {
                                if (w.Contains("5h") || w.Contains("five"))
                                {
                                    claudeFiveHour = (int)Math.Round(frac * 100);
                                    if (!string.IsNullOrEmpty(formattedReset)) claudeFiveHourReset = formattedReset;
                                }
                                else if (w.Contains("week"))
                                {
                                    claudeWeekly = (int)Math.Round(frac * 100);
                                    if (!string.IsNullOrEmpty(formattedReset)) claudeWeeklyReset = formattedReset;
                                }
                            }
                        }
                    }
                }

                if (!parsedFromSummary && qModels != null)
                {
                    double minGeminiFiveHour = 1.0;
                    double minGeminiWeekly = 1.0;
                    bool hasGeminiFiveHourReset = false;
                    bool hasGeminiWeeklyReset = false;

                    double minClaudeFiveHour = 1.0;
                    double minClaudeWeekly = 1.0;
                    bool hasClaudeFiveHourReset = false;
                    bool hasClaudeWeeklyReset = false;

                    foreach (var mObj in qModels)
                    {
                        var m = mObj as Dictionary<string, object>;
                        if (m == null) continue;
                        string mId = m.ContainsKey("id") ? m["id"].ToString() : "";
                        double frac = 1.0;
                        if (m.ContainsKey("remainingFraction") && m["remainingFraction"] != null)
                        {
                            double.TryParse(m["remainingFraction"].ToString(), out frac);
                        }
                        string rawReset = m.ContainsKey("resetTime") && m["resetTime"] != null ? m["resetTime"].ToString() : "";

                        bool isWeekly = false;
                        double spanHours = 0.0;
                        if (!string.IsNullOrEmpty(rawReset))
                        {
                            DateTime utc;
                            if (DateTime.TryParse(rawReset, null, DateTimeStyles.AdjustToUniversal, out utc))
                            {
                                TimeSpan span = utc - DateTime.UtcNow;
                                spanHours = span.TotalHours;
                                if (spanHours > 6.0) isWeekly = true;
                            }
                        }
                        if (mId.Contains("tiered") || mId.Contains("pro") || mId.Contains("weekly")) isWeekly = true;

                        if (mId.StartsWith("gemini-"))
                        {
                            if (isWeekly)
                            {
                                if (frac < minGeminiWeekly) minGeminiWeekly = frac;
                                if (!hasGeminiWeeklyReset && !string.IsNullOrEmpty(rawReset) && spanHours > 6.0)
                                {
                                    geminiWeeklyReset = FormatResetTime(rawReset);
                                    hasGeminiWeeklyReset = true;
                                }
                            }
                            else
                            {
                                if (frac < minGeminiFiveHour) minGeminiFiveHour = frac;
                                if (!hasGeminiFiveHourReset && !string.IsNullOrEmpty(rawReset))
                                {
                                    geminiFiveHourReset = FormatResetTime(rawReset);
                                    hasGeminiFiveHourReset = true;
                                }
                            }
                        }
                        else if (mId.StartsWith("claude-") || mId.StartsWith("gpt-"))
                        {
                            if (isWeekly)
                            {
                                if (frac < minClaudeWeekly) minClaudeWeekly = frac;
                                if (!hasClaudeWeeklyReset && !string.IsNullOrEmpty(rawReset) && spanHours > 6.0)
                                {
                                    claudeWeeklyReset = FormatResetTime(rawReset);
                                    hasClaudeWeeklyReset = true;
                                }
                            }
                            else
                            {
                                if (frac < minClaudeFiveHour) minClaudeFiveHour = frac;
                                if (!hasClaudeFiveHourReset && !string.IsNullOrEmpty(rawReset))
                                {
                                    claudeFiveHourReset = FormatResetTime(rawReset);
                                    hasClaudeFiveHourReset = true;
                                }
                            }
                        }
                    }

                    geminiFiveHour = (int)Math.Round(minGeminiFiveHour * 100);
                    geminiWeekly = (int)Math.Round(minGeminiWeekly * 100);
                    claudeFiveHour = (int)Math.Round(minClaudeFiveHour * 100);
                    claudeWeekly = (int)Math.Round(minClaudeWeekly * 100);
                }

                Grid groupsGrid = new Grid();
                groupsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                groupsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

                UIElement geminiGroupCard = CreateUnifiedQuotaGroupCard("🔮 Gemini 模型", "5小时/周度限额", geminiFiveHour, geminiFiveHourReset, geminiWeekly, geminiWeeklyReset, false);
                Grid.SetColumn((FrameworkElement)geminiGroupCard, 0);
                groupsGrid.Children.Add(geminiGroupCard);

                UIElement claudeGroupCard = CreateUnifiedQuotaGroupCard("⚡ Claude & GPT", "3P模型独立池", claudeFiveHour, claudeFiveHourReset, claudeWeekly, claudeWeeklyReset, true);
                Grid.SetColumn((FrameworkElement)claudeGroupCard, 1);
                groupsGrid.Children.Add(claudeGroupCard);

                cardStack.Children.Add(groupsGrid);
            }

            card.Child = cardStack;
            return card;
        }

        private string FormatResetTime(string rawUtc)
        {
            try
            {
                DateTime utc;
                if (DateTime.TryParse(rawUtc, null, DateTimeStyles.AdjustToUniversal, out utc))
                {
                    DateTime local = utc.ToLocalTime();
                    TimeSpan span = utc - DateTime.UtcNow;
                    string countdown = "已重置";
                    if (span.TotalMinutes > 0)
                    {
                        if (span.TotalDays >= 1)
                        {
                            countdown = ((int)Math.Ceiling(span.TotalDays)).ToString() + "天后刷新";
                            return local.ToString("M月d日 HH:mm") + " (" + countdown + ")";
                        }
                        else if (span.Hours > 0)
                        {
                            countdown = span.Hours.ToString() + "小时" + span.Minutes.ToString() + "分后刷新";
                            return local.ToString("HH:mm") + " (" + countdown + ")";
                        }
                        else
                        {
                            countdown = span.Minutes.ToString() + "分后刷新";
                            return local.ToString("HH:mm") + " (" + countdown + ")";
                        }
                    }
                    return local.ToString("HH:mm") + " (" + countdown + ")";
                }
            }
            catch { }
            return rawUtc;
        }

        private UIElement CreateUnifiedQuotaGroupCard(string title, string subtitle, int fiveHourPercent, string fiveHourReset, int weeklyPercent, string weeklyReset, bool isRight = false)
        {
            Border groupBorder = new Border
            {
                Background = new SolidColorBrush(ColCardMuted),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(8, 6, 8, 6),
                Margin = new Thickness(isRight ? 3 : 0, 0, isRight ? 0 : 3, 0)
            };
            StackPanel sp = new StackPanel();

            // Header
            StackPanel header = new StackPanel { Margin = new Thickness(0, 0, 0, 5) };
            header.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.Bold, FontSize = 11, Foreground = new SolidColorBrush(ColTextMain) });
            header.Children.Add(new TextBlock { Text = subtitle, FontSize = 8.5, Foreground = new SolidColorBrush(ColTextMuted), Margin = new Thickness(0, 1, 0, 0) });
            sp.Children.Add(header);

            // Row 1: 5-Hour Limit
            sp.Children.Add(CreateQuotaMeterRow("5小时剩余", fiveHourPercent, fiveHourReset));

            // Row 2: Weekly Limit
            sp.Children.Add(CreateQuotaMeterRow("周剩余", weeklyPercent, weeklyReset, true));

            groupBorder.Child = sp;
            return groupBorder;
        }

        private UIElement CreateQuotaMeterRow(string label, int percent, string resetInfo, bool isWeekly = false)
        {
            Border row = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(6, 3, 6, 3),
                Margin = new Thickness(0, 0, 0, isWeekly ? 0 : 3)
            };
            Grid grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(24) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            // Circular Ring
            Grid circleGrid = new Grid { Width = 20, Height = 20, VerticalAlignment = VerticalAlignment.Center };
            System.Windows.Shapes.Ellipse bgCircle = new System.Windows.Shapes.Ellipse
            {
                Width = 20,
                Height = 20,
                Stroke = new SolidColorBrush(ColBorder),
                StrokeThickness = 2.2
            };
            circleGrid.Children.Add(bgCircle);

            System.Windows.Media.Color ringColor = GetQuotaColor(percent);

            System.Windows.Shapes.Path progressPath = new System.Windows.Shapes.Path
            {
                Stroke = new SolidColorBrush(ringColor),
                StrokeThickness = 2.2,
                StrokeEndLineCap = PenLineCap.Round,
                Data = CreateArcGeometry(10, 10, 8.5, 0, (percent / 100.0) * 359.9)
            };
            circleGrid.Children.Add(progressPath);
            Grid.SetColumn(circleGrid, 0);
            grid.Children.Add(circleGrid);

            // Center Text Info
            StackPanel textGroup = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(5, 0, 0, 0) };
            textGroup.Children.Add(new TextBlock { Text = label, FontSize = 10, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain) });
            textGroup.Children.Add(new TextBlock { Text = resetInfo, FontSize = 8.5, Foreground = new SolidColorBrush(ColTextMuted), Margin = new Thickness(0, 1, 0, 0) });
            Grid.SetColumn(textGroup, 1);
            grid.Children.Add(textGroup);

            // Right Percent Number
            TextBlock txtPercent = new TextBlock
            {
                Text = percent + "%",
                FontFamily = new System.Windows.Media.FontFamily("Consolas"),
                FontSize = 11.5,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(ringColor),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(4, 0, 2, 0)
            };
            Grid.SetColumn(txtPercent, 2);
            grid.Children.Add(txtPercent);

            row.Child = grid;
            return row;
        }

        private Geometry CreateArcGeometry(double centerX, double centerY, double radius, double startAngle, double endAngle)
        {
            if (endAngle <= startAngle) return new PathGeometry();
            double startRad = (startAngle - 90) * Math.PI / 180.0;
            double endRad = (endAngle - 90) * Math.PI / 180.0;

            System.Windows.Point startPoint = new System.Windows.Point(centerX + radius * Math.Cos(startRad), centerY + radius * Math.Sin(startRad));
            System.Windows.Point endPoint = new System.Windows.Point(centerX + radius * Math.Cos(endRad), centerY + radius * Math.Sin(endRad));

            bool isLargeArc = (endAngle - startAngle) > 180.0;

            PathFigure figure = new PathFigure { StartPoint = startPoint, IsClosed = false };
            figure.Segments.Add(new ArcSegment(endPoint, new System.Windows.Size(radius, radius), 0, isLargeArc, SweepDirection.Clockwise, true));

            PathGeometry geometry = new PathGeometry();
            geometry.Figures.Add(figure);
            return geometry;
        }

        private void LaunchCodexService()
        {
            btnLaunchCodex.IsEnabled = false;
            SetCodexStatus("正在准备 API Service 环境并唤起 Codex 桌面端...");
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    string selModel = modelPicker.SelectedModelId;
                    if (string.IsNullOrEmpty(selModel)) selModel = "gemini-3.7-flash-high";

                    SendApiPost("api/codex/launch", "{\"model\":\"" + selModel + "\"}");
                    Dispatcher.Invoke((Action)delegate
                    {
                        SetCodexStatus("Codex 桌面端已启动！关闭 Codex 窗口后将自动无感恢复官方配置。");
                        btnLaunchCodex.IsEnabled = true;

                        if (minimizeOnCodexLaunch)
                        {
                            WindowState = WindowState.Minimized;
                            Hide();
                            if (!CheckHasShownTrayTipPersisted())
                            {
                                trayIcon.ShowBalloonTip(2000, "Antigravity Bridge Codex", "Codex 已启动接管，ABC 主界面已自动最小化至系统托盘后台运行。", System.Windows.Forms.ToolTipIcon.Info);
                                MarkTrayTipShownPersisted();
                            }
                        }
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        SetCodexStatus("启动失败: " + ex.Message);
                        btnLaunchCodex.IsEnabled = true;
                    });
                }
            });
        }

        private void RestoreOfficialConfig()
        {
            btnRestore.IsEnabled = false;
            SetCodexStatus("正在执行官方配置还原与历史记录净化...");
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost("api/codex/restore", "{}");
                    Dispatcher.Invoke((Action)delegate
                    {
                        SetCodexStatus("已成功确认并恢复官方 OpenAI 默认配置与纯净历史记录。");
                        btnRestore.IsEnabled = true;
                        FetchDashboardData();
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        SetCodexStatus("恢复失败: " + ex.Message);
                        btnRestore.IsEnabled = true;
                    });
                }
            });
        }

        private void ToggleCoreService()
        {
            btnToggleCore.IsEnabled = false;
            string endpoint = isCoreRunning ? "api/proxy/stop" : "api/proxy/start";
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost(endpoint, "{}");
                    Dispatcher.Invoke((Action)delegate
                    {
                        btnToggleCore.IsEnabled = true;
                        FetchDashboardData();
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        btnToggleCore.IsEnabled = true;
                        MessageBox.Show("服务操作失败: " + ex.Message, "AntigravityCodexBridge");
                    });
                }
            });
        }

        private void OnModelSelected(string modelId)
        {
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost("api/codex/model", "{\"model\":\"" + modelId + "\"}");
                }
                catch { }
            });
        }

        private class ProxyNodeItem
        {
            public string Text { get; set; }
            public int Port { get; set; }
            public string Name { get; set; }
            public override string ToString() { return Text; }
        }

        private void SwitchToView(string view)
        {
            currentView = view;
            if (view == "proxy")
            {
                mainScroll.Visibility = Visibility.Collapsed;
                proxySettingsScroll.Visibility = Visibility.Visible;

                btnNavDashboard.Background = new SolidColorBrush(ColCardMuted);
                btnNavDashboard.Foreground = new SolidColorBrush(ColTextMain);

                btnNavProxySettings.Background = new SolidColorBrush(ColPrimaryLight);
                btnNavProxySettings.Foreground = new SolidColorBrush(ColPrimaryDark);

                LoadProxySettingsView();
            }
            else
            {
                proxySettingsScroll.Visibility = Visibility.Collapsed;
                mainScroll.Visibility = Visibility.Visible;

                btnNavDashboard.Background = new SolidColorBrush(ColPrimaryLight);
                btnNavDashboard.Foreground = new SolidColorBrush(ColPrimaryDark);

                btnNavProxySettings.Background = new SolidColorBrush(ColCardMuted);
                btnNavProxySettings.Foreground = new SolidColorBrush(ColTextMain);

                FetchDashboardData();
            }
        }

        private ScrollViewer BuildProxySettingsView()
        {
            ScrollViewer sv = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(28, 24, 28, 28), Visibility = Visibility.Collapsed };
            StackPanel body = new StackPanel();

            // 1. Header Row
            Grid pageHeader = new Grid { Margin = new Thickness(0, 0, 0, 20) };
            pageHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pageHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel titleSp = new StackPanel();
            titleSp.Children.Add(new TextBlock { Text = "🌐 代理配置", FontSize = 20, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) });
            titleSp.Children.Add(new TextBlock { Text = "模式 1 默认跟随系统网络；模式 2 导入机场订阅与住宅 ISP 开启多账号物理级独立出口隔离。", FontSize = 12, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 12, 0) });
            Grid.SetColumn(titleSp, 0);
            pageHeader.Children.Add(titleSp);

            Button btnBackToDash = CreateButton("🔙 返回仪表盘", ColCardMuted, new SolidColorBrush(ColTextMain), 11.5);
            btnBackToDash.Padding = new Thickness(14, 6, 14, 6);
            btnBackToDash.Click += (s, e) => SwitchToView("dashboard");
            Grid.SetColumn(btnBackToDash, 1);
            pageHeader.Children.Add(btnBackToDash);
            body.Children.Add(pageHeader);

            // 2. Mode Selection Card
            Border modeCard = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(20),
                Margin = new Thickness(0, 0, 0, 16)
            };
            StackPanel modeSp = new StackPanel();
            modeSp.Children.Add(new TextBlock { Text = "出海网络工作模式", FontSize = 14.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 12) });

            Grid modeGrid = new Grid();
            modeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            modeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            // Mode 1 Option Card
            Border cardMode1 = new Border { Background = new SolidColorBrush(ColCardMuted), BorderBrush = new SolidColorBrush(ColBorder), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), Padding = new Thickness(14), Margin = new Thickness(0, 0, 8, 0), Cursor = Cursors.Hand };
            StackPanel spM1 = new StackPanel();
            rbProxyModeDefault = new RadioButton { GroupName = "ProxyModeSelectGroup", Content = "模式 1：跟随系统默认代理 (0配置，开箱即用)", FontSize = 12.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) };
            spM1.Children.Add(rbProxyModeDefault);
            spM1.Children.Add(new TextBlock { Text = "适合单账号普通用户。无需任何网络配置，直接跟随你电脑当前默认的代理出海。", FontSize = 11.5, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap });
            cardMode1.Child = spM1;
            Grid.SetColumn(cardMode1, 0);
            modeGrid.Children.Add(cardMode1);

            // Mode 2 Option Card
            Border cardMode2 = new Border { Background = new SolidColorBrush(ColCardMuted), BorderBrush = new SolidColorBrush(ColPrimary), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), Padding = new Thickness(14), Margin = new Thickness(8, 0, 0, 0), Cursor = Cursors.Hand };
            StackPanel spM2 = new StackPanel();
            rbProxyModeIsolated = new RadioButton { GroupName = "ProxyModeSelectGroup", Content = "模式 2：高级多出口独立隔离模式 (多账号防风控)", FontSize = 12.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColPrimaryDark), Margin = new Thickness(0, 0, 0, 4), IsChecked = true };
            spM2.Children.Add(rbProxyModeIsolated);
            spM2.Children.Add(new TextBlock { Text = "适合多账号矩阵用户。导入订阅或住宅 ISP，系统在后台为各账号开辟独立端口，物理级防串流风控。", FontSize = 11.5, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap });
            cardMode2.Child = spM2;
            Grid.SetColumn(cardMode2, 1);
            modeGrid.Children.Add(cardMode2);

            modeSp.Children.Add(modeGrid);
            modeCard.Child = modeSp;
            body.Children.Add(modeCard);

            Border cardMode1Notice = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(24),
                Margin = new Thickness(0, 0, 0, 16),
                Visibility = Visibility.Collapsed
            };
            StackPanel spNotice = new StackPanel();
            spNotice.Children.Add(new TextBlock { Text = "🌐 当前生效：模式 1（跟随系统默认代理）", FontSize = 14.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColGreen), Margin = new Thickness(0, 0, 0, 8) });
            spNotice.Children.Add(new TextBlock { Text = "所有 Google 账号将直接复用你电脑当前正在运行的代理网络（如西游云/Clash 7888 或系统网络）出海，无需配置或分配任何独立端口。\n点击下方按钮即可保存并生效。", FontSize = 12.5, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap });

            StackPanel btnRowM1 = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 16, 0, 0) };
            Button btnSaveM1 = CreateButton("💾 保存当前设置 (模式 1)", ColPrimary, System.Windows.Media.Brushes.White, 12, true);
            btnSaveM1.Padding = new Thickness(18, 7, 18, 7);
            btnSaveM1.Click += (s, e) => SaveAndSyncProxySettings();
            btnRowM1.Children.Add(btnSaveM1);
            spNotice.Children.Add(btnRowM1);
            cardMode1Notice.Child = spNotice;
            body.Children.Add(cardMode1Notice);

            // 3. Inputs Card
            Border inputsCard = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(20),
                Margin = new Thickness(0, 0, 0, 16)
            };
            StackPanel inSp = new StackPanel();
            inSp.Children.Add(new TextBlock { Text = "节点与订阅导入", FontSize = 14.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 10) });

            Border channelPlanCard = new Border { Background = new SolidColorBrush(ColCardMuted), BorderBrush = new SolidColorBrush(ColBorder), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 14) };
            StackPanel channelPlanSp = new StackPanel();
            Grid channelLimitRow = new Grid { Margin = new Thickness(0, 0, 0, 6) };
            channelLimitRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            channelLimitRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(68) });
            channelLimitRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            TextBlock channelLimitLabel = new TextBlock { Text = "最大独立通道数", FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 10, 0) };
            Grid.SetColumn(channelLimitLabel, 0);
            channelLimitRow.Children.Add(channelLimitLabel);
            txtChannelLimit = new TextBox { Text = "5", Height = 30, MaxLength = 2, FontSize = 12, TextAlignment = TextAlignment.Center, Background = new SolidColorBrush(ColCard), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(4), Margin = new Thickness(0, 0, 10, 0) };
            Grid.SetColumn(txtChannelLimit, 1);
            channelLimitRow.Children.Add(txtChannelLimit);
            TextBlock channelLimitHint = new TextBlock { Text = "默认 5。请依据代理商套餐允许的同时设备/并发连接数设置；本地端口数不等同设备数，但会增加并行上游通道。", FontSize = 11, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(channelLimitHint, 2);
            channelLimitRow.Children.Add(channelLimitHint);
            channelPlanSp.Children.Add(channelLimitRow);

            chkManualPorts = new CheckBox { Content = "手动指定端口（高级）", FontSize = 11.5, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 2, 0, 6) };
            channelPlanSp.Children.Add(chkManualPorts);
            txtManualPorts = new TextBox { Height = 32, FontSize = 12, IsEnabled = false, Background = new SolidColorBrush(ColCard), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4), ToolTip = "例如：18001, 18002。可以只填一部分，其余由系统自动补齐。", Margin = new Thickness(0, 0, 0, 5) };
            channelPlanSp.Children.Add(txtManualPorts);
            channelPlanSp.Children.Add(new TextBlock { Text = "可填写部分或全部端口，用逗号分隔；不足的数量由系统从 17892 起自动补齐。允许范围 1024～65535，软件安全上限 50 个通道。", FontSize = 10.5, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 5) });
            txtPlannedPorts = new TextBlock { Text = "端口计划：17892、17893、17894、17895、17896", FontSize = 10.5, Foreground = new SolidColorBrush(ColPrimaryDark), TextWrapping = TextWrapping.Wrap };
            channelPlanSp.Children.Add(txtPlannedPorts);
            channelPlanCard.Child = channelPlanSp;
            inSp.Children.Add(channelPlanCard);

            txtChannelLimit.TextChanged += (s, e) => { UpdateChannelPortPreview(); UpdateSelectedNodesCount(); };
            txtManualPorts.TextChanged += (s, e) => UpdateChannelPortPreview();
            chkManualPorts.Checked += (s, e) => { txtManualPorts.IsEnabled = true; UpdateChannelPortPreview(); };
            chkManualPorts.Unchecked += (s, e) => { txtManualPorts.IsEnabled = false; UpdateChannelPortPreview(); };

            // Import Sub-mode selector (Tab-like Pills)
            Border tabBorder = new Border { Background = new SolidColorBrush(ColCardMuted), CornerRadius = new CornerRadius(8), Padding = new Thickness(4), Margin = new Thickness(0, 0, 0, 14) };
            Grid tabGrid = new Grid();
            tabGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            tabGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            rbImportSubLink = new RadioButton { GroupName = "ImportSubModeGroup", Content = "🔗 订阅链接导入 (通用)", FontSize = 12, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), IsChecked = true, Margin = new Thickness(6, 4, 6, 4) };
            rbImportAccount = new RadioButton { GroupName = "ImportSubModeGroup", Content = "🔑 官网账号托管 (自动更新/防失效)", FontSize = 12, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColPrimaryDark), Margin = new Thickness(6, 4, 6, 4) };

            Grid.SetColumn(rbImportSubLink, 0);
            Grid.SetColumn(rbImportAccount, 1);
            tabGrid.Children.Add(rbImportSubLink);
            tabGrid.Children.Add(rbImportAccount);
            tabBorder.Child = tabGrid;
            inSp.Children.Add(tabBorder);

            // Panel A: Subscription URL
            panelImportSubLink = new StackPanel();
            panelImportSubLink.Children.Add(new TextBlock { Text = "机场订阅链接 (Clash / 通用 Base64):", FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) });
            txtProxySubUrl = new TextBox { Height = 34, FontSize = 12, Background = new SolidColorBrush(ColCardMuted), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4), Margin = new Thickness(0, 0, 0, 12) };
            panelImportSubLink.Children.Add(txtProxySubUrl);
            inSp.Children.Add(panelImportSubLink);

            // Panel B: Direct Official Account Login
            panelImportAccount = new StackPanel { Visibility = Visibility.Collapsed };
            panelImportAccount.Children.Add(new TextBlock { Text = "机场官网 API / 网站地址 (默认已适配西游云):", FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) });
            txtProxyApiBaseUrl = new TextBox { Text = "https://xyapi.kilxs.cn/api/v1", Height = 34, FontSize = 12, Background = new SolidColorBrush(ColCardMuted), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4), Margin = new Thickness(0, 0, 0, 10) };
            panelImportAccount.Children.Add(txtProxyApiBaseUrl);

            Grid accRow = new Grid { Margin = new Thickness(0, 0, 0, 10) };
            accRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            accRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            StackPanel accLeft = new StackPanel { Margin = new Thickness(0, 0, 6, 0) };
            accLeft.Children.Add(new TextBlock { Text = "登录账号 / 邮箱:", FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) });
            txtProxyAccountEmail = new TextBox { Height = 34, FontSize = 12, Background = new SolidColorBrush(ColCardMuted), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4) };
            accLeft.Children.Add(txtProxyAccountEmail);
            Grid.SetColumn(accLeft, 0);
            accRow.Children.Add(accLeft);

            StackPanel accRight = new StackPanel { Margin = new Thickness(6, 0, 0, 0) };
            accRight.Children.Add(new TextBlock { Text = "登录密码:", FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) });
            txtProxyAccountPassword = new PasswordBox { Height = 34, FontSize = 12, Background = new SolidColorBrush(ColCardMuted), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4) };
            accRight.Children.Add(txtProxyAccountPassword);
            Grid.SetColumn(accRight, 1);
            accRow.Children.Add(accRight);
            panelImportAccount.Children.Add(accRow);

            panelImportAccount.Children.Add(new TextBlock { Text = "💡 登录时自动拉取最新订阅，密码不会落盘；云端拉取失败时会读取本机西游云已登录会话作为兜底。", FontSize = 11.5, Foreground = new SolidColorBrush(ColPrimaryDark), Margin = new Thickness(0, 0, 0, 12) });
            inSp.Children.Add(panelImportAccount);

            // Tab Switching handlers
            rbImportSubLink.Checked += (s, e) =>
            {
                panelImportSubLink.Visibility = Visibility.Visible;
                panelImportAccount.Visibility = Visibility.Collapsed;
            };
            rbImportAccount.Checked += (s, e) =>
            {
                panelImportSubLink.Visibility = Visibility.Collapsed;
                panelImportAccount.Visibility = Visibility.Visible;
            };

            // Multi Custom Single Nodes Section
            inSp.Children.Add(new TextBlock { Text = "自定义专属单节点 / 静态住宅 ISP 列表 (可添加多个):", FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 6) });

            panelCustomNodesList = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
            inSp.Children.Add(panelCustomNodesList);

            Grid addNodeGrid = new Grid { Margin = new Thickness(0, 0, 0, 14) };
            addNodeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            addNodeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(160) });
            addNodeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            txtNewNodeInput = new TextBox { Height = 34, FontSize = 12, Background = new SolidColorBrush(ColCardMuted), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4), Margin = new Thickness(0, 0, 6, 0) };
            Grid.SetColumn(txtNewNodeInput, 0);
            addNodeGrid.Children.Add(txtNewNodeInput);

            txtNewNodeName = new TextBox { Height = 34, FontSize = 12, Background = new SolidColorBrush(ColCardMuted), Foreground = new SolidColorBrush(ColTextMain), BorderBrush = new SolidColorBrush(ColBorder), Padding = new Thickness(8, 4, 8, 4), Margin = new Thickness(0, 0, 6, 0) };
            Grid.SetColumn(txtNewNodeName, 1);
            addNodeGrid.Children.Add(txtNewNodeName);

            btnAddCustomNode = CreateButton("➕ 添加单节点", ColCardMuted, new SolidColorBrush(ColPrimaryDark), 11.5);
            btnAddCustomNode.Height = 34;
            btnAddCustomNode.Padding = new Thickness(14, 0, 14, 0);
            btnAddCustomNode.Click += (s, e) => AddCustomSingleNode();
            Grid.SetColumn(btnAddCustomNode, 2);
            addNodeGrid.Children.Add(btnAddCustomNode);

            inSp.Children.Add(addNodeGrid);
            RenderCustomNodesList();

            Grid actionRow = new Grid();
            actionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            actionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            txtProxySyncStatus = new TextBlock { Text = "", FontSize = 12, Foreground = new SolidColorBrush(ColGreen), VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 12, 0) };
            Grid.SetColumn(txtProxySyncStatus, 0);
            actionRow.Children.Add(txtProxySyncStatus);

            Button btnFetchNodes = CreateButton("📥 解析并优选节点", ColPrimary, System.Windows.Media.Brushes.White, 12, true);
            btnFetchNodes.Padding = new Thickness(18, 7, 18, 7);
            btnFetchNodes.Click += (s, e) => FetchCandidateNodes();
            Grid.SetColumn(btnFetchNodes, 1);
            actionRow.Children.Add(btnFetchNodes);
            inSp.Children.Add(actionRow);

            inputsCard.Child = inSp;
            body.Children.Add(inputsCard);

            // 3.5 Node Multi-Selector Card (02.5 可选节点列表与智能优选)
            cardNodeSelector = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(20),
                Margin = new Thickness(0, 0, 0, 16),
                Visibility = Visibility.Collapsed
            };
            StackPanel nodeSelSp = new StackPanel();

            Grid topSelGrid = new Grid { Margin = new Thickness(0, 0, 0, 12) };
            topSelGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            topSelGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel summarySp = new StackPanel();
            summarySp.Children.Add(new TextBlock { Text = "节点选择与智能优选", FontSize = 14.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 0, 4) });
            txtNodeSelectorSummary = new TextBlock { Text = "已自动排除香港等受限地区，系统为您智能优选 5 个专线/高速节点：", FontSize = 12, Foreground = new SolidColorBrush(ColTextMuted), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 12, 0) };
            summarySp.Children.Add(txtNodeSelectorSummary);
            Grid.SetColumn(summarySp, 0);
            topSelGrid.Children.Add(summarySp);

            StackPanel quickBtnRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            btnPingCandidateNodes = CreateButton("🔄 刷新全部延迟", ColCardMuted, new SolidColorBrush(ColPrimaryDark), 11);
            btnPingCandidateNodes.Padding = new Thickness(10, 4, 10, 4);
            btnPingCandidateNodes.Margin = new Thickness(0, 0, 6, 0);
            btnPingCandidateNodes.Click += (s, e) => PingAllCandidateNodes();
            quickBtnRow.Children.Add(btnPingCandidateNodes);

            Button btnSelectRecommended = CreateButton("⭐ 仅选推荐", ColPrimaryLight, new SolidColorBrush(ColPrimaryDark), 11);
            btnSelectRecommended.Padding = new Thickness(10, 4, 10, 4);
            btnSelectRecommended.Margin = new Thickness(0, 0, 6, 0);
            btnSelectRecommended.Click += (s, e) => SelectRecommendedOnly();
            quickBtnRow.Children.Add(btnSelectRecommended);

            Button btnSelectAll = CreateButton("☑️ 选满上限", ColCardMuted, new SolidColorBrush(ColTextMain), 11);
            btnSelectAll.Padding = new Thickness(10, 4, 10, 4);
            btnSelectAll.Margin = new Thickness(0, 0, 6, 0);
            btnSelectAll.Click += (s, e) => SelectAllNodes(true);
            quickBtnRow.Children.Add(btnSelectAll);

            Button btnClearAll = CreateButton("⬜ 清空", ColCardMuted, new SolidColorBrush(ColTextMuted), 11);
            btnClearAll.Padding = new Thickness(10, 4, 10, 4);
            btnClearAll.Click += (s, e) => SelectAllNodes(false);
            quickBtnRow.Children.Add(btnClearAll);

            Grid.SetColumn(quickBtnRow, 1);
            topSelGrid.Children.Add(quickBtnRow);
            nodeSelSp.Children.Add(topSelGrid);

            ScrollViewer nodesScroll = new ScrollViewer { MaxHeight = 360, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Margin = new Thickness(0, 0, 0, 14) };
            nodesScroll.PreviewMouseWheel += (s, e) =>
            {
                var nodeSv = s as ScrollViewer;
                if (nodeSv != null)
                {
                    double current = nodeSv.VerticalOffset;
                    double target = current - (e.Delta * 0.75);
                    if (target < 0) target = 0;
                    if (target > nodeSv.ScrollableHeight) target = nodeSv.ScrollableHeight;
                    nodeSv.ScrollToVerticalOffset(target);
                    e.Handled = true;
                }
            };
            panelAvailableNodesList = new StackPanel();
            nodesScroll.Content = panelAvailableNodesList;
            nodeSelSp.Children.Add(nodesScroll);

            Grid activationButtons = new Grid { Margin = new Thickness(0, 8, 0, 0) };
            for (int i = 0; i < 4; i++)
            {
                activationButtons.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            }

            btnPreparePlan = CreateButton("① 生成端口计划 (已选 0 个)", ColPrimary, System.Windows.Media.Brushes.White, 11.5, true);
            btnPreparePlan.Padding = new Thickness(10, 9, 10, 9);
            btnPreparePlan.Margin = new Thickness(0, 0, 5, 0);
            btnPreparePlan.Content = "⚡ 使用内置 Mihomo 应用独立通道（已选 0 个）";
            btnPreparePlan.Click += (s, e) => PrepareSelectedNodesPlan();
            Grid.SetColumn(btnPreparePlan, 0);
            Grid.SetColumnSpan(btnPreparePlan, 3);
            activationButtons.Children.Add(btnPreparePlan);

            btnCommitPending = CreateButton("② 退出西游云后写入", ColCardMuted, new SolidColorBrush(ColTextMuted), 11.5);
            btnCommitPending.Padding = new Thickness(10, 9, 10, 9);
            btnCommitPending.Margin = new Thickness(5, 0, 5, 0);
            btnCommitPending.Click += (s, e) => CommitPendingXiyouScriptAction();
            btnCommitPending.Visibility = Visibility.Collapsed;
            Grid.SetColumn(btnCommitPending, 1);
            activationButtons.Children.Add(btnCommitPending);

            btnVerifyActivation = CreateButton("③ 重开西游云后验证", ColCardMuted, new SolidColorBrush(ColTextMuted), 11.5);
            btnVerifyActivation.Padding = new Thickness(10, 9, 10, 9);
            btnVerifyActivation.Margin = new Thickness(5, 0, 5, 0);
            btnVerifyActivation.Click += (s, e) => VerifyPendingActivationAction();
            btnVerifyActivation.Visibility = Visibility.Collapsed;
            Grid.SetColumn(btnVerifyActivation, 2);
            activationButtons.Children.Add(btnVerifyActivation);

            btnRollbackActivation = CreateButton("恢复写入前备份", ColCardMuted, new SolidColorBrush(ColTextMuted), 11.5);
            btnRollbackActivation.Padding = new Thickness(10, 9, 10, 9);
            btnRollbackActivation.Margin = new Thickness(5, 0, 0, 0);
            btnRollbackActivation.Click += (s, e) => RollbackPendingXiyouScriptAction();
            Grid.SetColumn(btnRollbackActivation, 3);
            activationButtons.Children.Add(btnRollbackActivation);

            nodeSelSp.Children.Add(activationButtons);
            UpdateActivationStepButtons();

            cardNodeSelector.Child = nodeSelSp;
            body.Children.Add(cardNodeSelector);

            // 4. Active Egress Channels Matrix
            Border channelsCard = new Border
            {
                Background = new SolidColorBrush(ColCard),
                BorderBrush = new SolidColorBrush(ColBorder),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(20)
            };
            StackPanel chSp = new StackPanel();

            Grid chHeader = new Grid { Margin = new Thickness(0, 0, 0, 12) };
            chHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            chHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            chHeader.Children.Add(new TextBlock { Text = "专属独立出口通道", FontSize = 14.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), VerticalAlignment = VerticalAlignment.Center });

            Button btnPingEgress = CreateButton("🔄 测试通道延迟", ColCardMuted, new SolidColorBrush(ColPrimaryDark), 11);
            btnPingEgress.Padding = new Thickness(10, 4, 10, 4);
            btnPingEgress.Click += (s, e) => PingEgressChannels();
            Grid.SetColumn(btnPingEgress, 1);
            chHeader.Children.Add(btnPingEgress);
            chSp.Children.Add(chHeader);

            panelEgressCards = new StackPanel();
            chSp.Children.Add(panelEgressCards);
            channelsCard.Child = chSp;
            body.Children.Add(channelsCard);

            Action updateModeUI = () =>
            {
                bool isDef = rbProxyModeDefault.IsChecked == true;
                cardMode1.BorderBrush = isDef ? new SolidColorBrush(ColPrimary) : new SolidColorBrush(ColBorder);
                cardMode2.BorderBrush = !isDef ? new SolidColorBrush(ColPrimary) : new SolidColorBrush(ColBorder);
                rbProxyModeDefault.Foreground = isDef ? new SolidColorBrush(ColPrimaryDark) : new SolidColorBrush(ColTextMain);
                rbProxyModeIsolated.Foreground = !isDef ? new SolidColorBrush(ColPrimaryDark) : new SolidColorBrush(ColTextMain);

                // 联动控制区域显隐
                cardMode1Notice.Visibility = isDef ? Visibility.Visible : Visibility.Collapsed;
                inputsCard.Visibility = isDef ? Visibility.Collapsed : Visibility.Visible;
                cardNodeSelector.Visibility = (isDef || currentFetchedNodes == null || currentFetchedNodes.Count == 0) ? Visibility.Collapsed : Visibility.Visible;
                channelsCard.Visibility = isDef ? Visibility.Collapsed : Visibility.Visible;
            };

            rbProxyModeDefault.Checked += (s, e) => updateModeUI();
            rbProxyModeIsolated.Checked += (s, e) => updateModeUI();
            cardMode1.MouseLeftButtonUp += (s, e) => { rbProxyModeDefault.IsChecked = true; updateModeUI(); };
            cardMode2.MouseLeftButtonUp += (s, e) => { rbProxyModeIsolated.IsChecked = true; updateModeUI(); };

            sv.Content = body;
            return sv;
        }

        private void RenderCustomNodesList()
        {
            if (panelCustomNodesList == null) return;
            panelCustomNodesList.Children.Clear();

            if (customSingleNodes == null) customSingleNodes = new List<Dictionary<string, object>>();

            if (customSingleNodes.Count == 0)
            {
                panelCustomNodesList.Children.Add(new TextBlock
                {
                    Text = "尚未添加住宅 ISP 节点。凭据只从你在上方输入的节点生成，不再内置默认账号。",
                    FontSize = 11,
                    Foreground = new SolidColorBrush(ColTextMuted),
                    Margin = new Thickness(2, 4, 2, 8)
                });
                return;
            }

            for (int i = 0; i < customSingleNodes.Count; i++)
            {
                int nodeIdx = i;
                var nObj = customSingleNodes[i];
                string name = nObj.ContainsKey("name") ? nObj["name"].ToString() : "自定义节点";
                string raw = nObj.ContainsKey("raw") ? nObj["raw"].ToString() : "";

                Border itemCard = new Border
                {
                    Background = new SolidColorBrush(ColCardMuted),
                    BorderBrush = new SolidColorBrush(ColBorder),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(6),
                    Padding = new Thickness(10, 6, 10, 6),
                    Margin = new Thickness(0, 0, 0, 6)
                };

                Grid itemGrid = new Grid();
                itemGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                itemGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                StackPanel leftSp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                leftSp.Children.Add(new TextBlock { Text = "🇺🇸", FontSize = 13, Margin = new Thickness(0, 0, 6, 0) });
                leftSp.Children.Add(new TextBlock { Text = name, FontSize = 12, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), Margin = new Thickness(0, 0, 8, 0) });

                Border pill = new Border { Background = new SolidColorBrush(ColPrimaryLight), BorderBrush = new SolidColorBrush(ColPrimary), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4), Padding = new Thickness(4, 1, 4, 1), Margin = new Thickness(0, 0, 8, 0) };
                pill.Child = new TextBlock { Text = "静态住宅", FontSize = 9.5, Foreground = new SolidColorBrush(ColPrimaryDark), FontWeight = FontWeights.SemiBold };
                leftSp.Children.Add(pill);

                leftSp.Children.Add(new TextBlock { Text = MaskNodeSecret(raw), FontSize = 11, Foreground = new SolidColorBrush(ColTextMuted), VerticalAlignment = VerticalAlignment.Center });
                Grid.SetColumn(leftSp, 0);
                itemGrid.Children.Add(leftSp);

                Button btnDel = CreateButton("🗑️", ColCardMuted, new SolidColorBrush(ColRed), 10.5);
                btnDel.Padding = new Thickness(6, 2, 6, 2);
                btnDel.Click += (s, e) => RemoveCustomSingleNode(nodeIdx);
                Grid.SetColumn(btnDel, 1);
                itemGrid.Children.Add(btnDel);

                itemCard.Child = itemGrid;
                panelCustomNodesList.Children.Add(itemCard);
            }
        }

        private string MaskNodeSecret(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            int scheme = raw.IndexOf("://", StringComparison.Ordinal);
            int at = scheme >= 0 ? raw.IndexOf('@', scheme + 3) : -1;
            if (at > scheme)
            {
                string prefix = raw.Substring(0, scheme + 3);
                string userInfo = raw.Substring(scheme + 3, at - scheme - 3);
                int separator = userInfo.IndexOf(':');
                string user = separator >= 0 ? userInfo.Substring(0, separator) : userInfo;
                return prefix + user + ":***" + raw.Substring(at);
            }
            string[] parts = raw.Split(':');
            if (parts.Length >= 4) return parts[0] + ":" + parts[1] + ":" + parts[2] + ":***";
            return raw;
        }

        private void AddCustomSingleNode()
        {
            if (txtNewNodeInput == null) return;
            string raw = txtNewNodeInput.Text.Trim();
            if (string.IsNullOrEmpty(raw))
            {
                MessageBox.Show("请输入单节点配置地址（如 203.0.113.10:443:user:pass 或 socks5://...）", "提示", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            string name = (txtNewNodeName != null && !string.IsNullOrEmpty(txtNewNodeName.Text.Trim()))
                ? txtNewNodeName.Text.Trim()
                : (string.Format("专属单节点 #{0}", customSingleNodes.Count + 1));

            var newNode = new Dictionary<string, object>();
            newNode["name"] = name;
            newNode["raw"] = raw;
            customSingleNodes.Add(newNode);

            txtNewNodeInput.Text = "";
            if (txtNewNodeName != null) txtNewNodeName.Text = "";

            RenderCustomNodesList();
        }

        private void RemoveCustomSingleNode(int index)
        {
            if (index >= 0 && index < customSingleNodes.Count)
            {
                customSingleNodes.RemoveAt(index);
                RenderCustomNodesList();
            }
        }

        private bool TryReadChannelSettings(out int channelLimit, out List<int> manualPorts, out string error)
        {
            channelLimit = 5;
            manualPorts = new List<int>();
            error = "";

            string limitText = txtChannelLimit != null ? txtChannelLimit.Text.Trim() : "5";
            if (!int.TryParse(limitText, out channelLimit) || channelLimit < 1 || channelLimit > 50)
            {
                error = "最大独立通道数必须是 1～50 之间的整数";
                return false;
            }

            if (chkManualPorts == null || chkManualPorts.IsChecked != true) return true;
            string portsText = txtManualPorts != null ? txtManualPorts.Text.Trim() : "";
            if (string.IsNullOrEmpty(portsText)) return true;

            string[] parts = portsText.Split(new char[] { ',', '，', ';', '；', ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
            HashSet<int> seen = new HashSet<int>();
            foreach (string part in parts)
            {
                int port;
                if (!int.TryParse(part.Trim(), out port) || port < 1024 || port > 65535)
                {
                    error = "手动端口必须是 1024～65535 之间的整数";
                    return false;
                }
                if (port == proxyPort || port == 8317 || port == 19090)
                {
                    error = string.Format("端口 {0} 已被 Bridge 或 Mihomo 保留", port);
                    return false;
                }
                if (!seen.Add(port))
                {
                    error = "手动端口不能重复";
                    return false;
                }
                manualPorts.Add(port);
            }
            if (manualPorts.Count > channelLimit)
            {
                error = string.Format("手动端口数量不能超过通道上限 {0}", channelLimit);
                return false;
            }
            return true;
        }

        private void UpdateChannelPortPreview()
        {
            if (txtPlannedPorts == null) return;
            int channelLimit;
            List<int> manualPorts;
            string error;
            if (!TryReadChannelSettings(out channelLimit, out manualPorts, out error))
            {
                txtPlannedPorts.Text = "⚠️ " + error;
                txtPlannedPorts.Foreground = new SolidColorBrush(ColRed);
                return;
            }

            List<int> plannedPorts = new List<int>(manualPorts);
            HashSet<int> usedPorts = new HashSet<int>(plannedPorts);
            for (int port = 17892; plannedPorts.Count < channelLimit && port <= 65535; port++)
            {
                if (port == 19090 || usedPorts.Contains(port)) continue;
                plannedPorts.Add(port);
                usedPorts.Add(port);
            }
            txtPlannedPorts.Text = "端口计划：" + string.Join("、", plannedPorts.ConvertAll(delegate(int port) { return port.ToString(); }).ToArray());
            txtPlannedPorts.Foreground = new SolidColorBrush(ColPrimaryDark);
        }

        private void FetchCandidateNodes()
        {
            bool isAccountMode = rbImportAccount != null && rbImportAccount.IsChecked == true;
            string subUrl = txtProxySubUrl != null ? txtProxySubUrl.Text.Trim() : "";
            string apiBase = txtProxyApiBaseUrl != null ? txtProxyApiBaseUrl.Text.Trim() : "";
            string accEmail = txtProxyAccountEmail != null ? txtProxyAccountEmail.Text.Trim() : "";
            string accPass = txtProxyAccountPassword != null ? txtProxyAccountPassword.Password.Trim() : "";
            int channelLimit;
            List<int> manualPorts;
            string channelError;
            if (!TryReadChannelSettings(out channelLimit, out manualPorts, out channelError))
            {
                txtProxySyncStatus.Text = "⚠️ " + channelError;
                txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                return;
            }

            if (isAccountMode && (string.IsNullOrEmpty(accEmail) || string.IsNullOrEmpty(accPass)))
            {
                txtProxySyncStatus.Text = "⚠️ 请输入官网登录账号(邮箱)与密码";
                txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                return;
            }

            txtProxySyncStatus.Text = isAccountMode ? "正在向官网 API 认证并拉取节点..." : "正在在线拉取并智能解析节点...";
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            string reqPath = isAccountMode ? "api/network/account-login" : "api/network/fetch-nodes";
            var requestPayload = new Dictionary<string, object>();
            requestPayload["customNodes"] = customSingleNodes;
            requestPayload["channelLimit"] = channelLimit;
            requestPayload["manualPorts"] = manualPorts;
            if (isAccountMode)
            {
                requestPayload["apiBaseUrl"] = apiBase;
                requestPayload["email"] = accEmail;
                requestPayload["password"] = accPass;
            }
            else
            {
                requestPayload["subscriptionUrl"] = subUrl;
            }
            string reqBody = jsonSerializer.Serialize(requestPayload);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost(reqPath, reqBody);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    if (dict != null && dict.ContainsKey("ok") && !Convert.ToBoolean(dict["ok"]))
                    {
                        string errMsg = dict.ContainsKey("error") ? dict["error"].ToString() : (dict.ContainsKey("message") ? dict["message"].ToString() : "认证失败");
                        Dispatcher.Invoke((Action)delegate
                        {
                            txtProxySyncStatus.Text = "⚠️ " + errMsg;
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        });
                        return;
                    }

                    var nodesList = dict != null && dict.ContainsKey("nodes") ? dict["nodes"] as ArrayList : null;
                    int totalCount = dict != null && dict.ContainsKey("totalCount") ? Convert.ToInt32(dict["totalCount"]) : 0;
                    int recCount = dict != null && dict.ContainsKey("recommendedCount") ? Convert.ToInt32(dict["recommendedCount"]) : 0;

                    bool isFallback = dict != null && dict.ContainsKey("isFallback") && Convert.ToBoolean(dict["isFallback"]);
                    string fetchErr = (dict != null && dict.ContainsKey("fetchError")) ? dict["fetchError"].ToString() : "";

                    Dispatcher.Invoke((Action)delegate
                    {
                        currentFetchedNodes.Clear();
                        if (nodesList != null)
                            foreach (var item in nodesList)
                            {
                                var nDict = item as Dictionary<string, object>;
                                if (nDict != null) currentFetchedNodes.Add(nDict);
                            }
                        selectedCandidateNodeIds.Clear();
                        for (int i = 0; i < currentFetchedNodes.Count; i++)
                        {
                            var candidate = currentFetchedNodes[i];
                            if (candidate.ContainsKey("recommended") && Convert.ToBoolean(candidate["recommended"]))
                                selectedCandidateNodeIds.Add(GetCandidateNodeId(candidate, i));
                        }
                        hasCandidateSelection = true;

                        string warningMsg = (dict != null && dict.ContainsKey("warning")) ? dict["warning"].ToString() : "";

                        if (currentFetchedNodes.Count == 0)
                        {
                            txtProxySyncStatus.Text = string.Format("⚠️ 未能解析到有效节点: {0}", string.IsNullOrEmpty(fetchErr) ? "请检查账号密码或订阅链接" : fetchErr);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                            cardNodeSelector.Visibility = Visibility.Collapsed;
                            return;
                        }

                        if (!string.IsNullOrEmpty(warningMsg))
                        {
                            txtProxySyncStatus.Text = string.Format("💡 {0}", warningMsg);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                            txtNodeSelectorSummary.Text = string.Format("已为您自动载入 {0} 个出海节点，智能优选 {1} 个专线/高速节点：", currentFetchedNodes.Count, recCount);
                        }
                        else if (!string.IsNullOrEmpty(fetchErr))
                        {
                            txtProxySyncStatus.Text = string.Format("⚠️ 订阅拉取失败: {0}（已载入本地专线兜底）", fetchErr);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                            txtNodeSelectorSummary.Text = string.Format("远程订阅拉取受阻（{0}），已启用本地优质专线节点供您选择：", fetchErr);
                        }
                        else if (isAccountMode)
                        {
                            txtProxySyncStatus.Text = string.Format("✓ 官网账号认证成功，已拉取并托管 {0} 个最新出海节点", currentFetchedNodes.Count);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                            txtNodeSelectorSummary.Text = string.Format("已通过官网账号成功拉取 {0} 个最新节点，智能优选 {1} 个专线/高速节点：", currentFetchedNodes.Count, recCount);
                        }
                        else if (isFallback && string.IsNullOrEmpty(subUrl))
                        {
                            txtProxySyncStatus.Text = string.Format("⚠️ 当前仅载入 {0} 个自定义住宅节点；激活前还需要从订阅或本地西游云会话读取新加坡专线", currentFetchedNodes.Count);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                            txtNodeSelectorSummary.Text = string.Format("当前只有自定义节点（共 {0} 个），系统不会伪造中转节点；请导入包含新加坡 IEPL/IPLC/专线的真实订阅：", currentFetchedNodes.Count);
                        }
                        else
                        {
                            txtProxySyncStatus.Text = string.Format("✓ 已成功从订阅拉取并解析 {0} 个出海节点（已剔除受限地区）", currentFetchedNodes.Count);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                            txtNodeSelectorSummary.Text = string.Format("已成功拉取 {0} 个可用出海节点（已排除香港等受限地区），智能优选 {1} 个专线/高速节点（可滚动查看全部）：", currentFetchedNodes.Count, recCount);
                        }

                        cardNodeSelector.Visibility = Visibility.Visible;
                        RenderAvailableNodesSelector();
                        PingAllCandidateNodes();
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        txtProxySyncStatus.Text = "⚠️ 解析节点失败: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                    });
                }
            });
        }

        private string GetCandidateNodeId(Dictionary<string, object> node, int fallbackIndex)
        {
            if (node != null && node.ContainsKey("id") && node["id"] != null) return node["id"].ToString();
            if (node != null && node.ContainsKey("name") && node["name"] != null) return node["name"].ToString();
            return fallbackIndex.ToString();
        }

        private void RenderAvailableNodesSelector()
        {
            panelAvailableNodesList.Children.Clear();
            nodeCheckBoxes.Clear();
            nodeLatencyPills.Clear();
            nodeLatencyTexts.Clear();
            candidatePingButtons.Clear();

            if (currentFetchedNodes.Count == 0)
            {
                panelAvailableNodesList.Children.Add(new TextBlock { Text = "未解析到任何可用出海节点，请检查订阅链接或输入住宅 ISP。", Foreground = new SolidColorBrush(ColTextMuted), Margin = new Thickness(0, 10, 0, 10) });
                UpdateSelectedNodesCount();
                return;
            }

            Grid grid = new Grid { Margin = new Thickness(0, 4, 0, 0) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            int rows = (currentFetchedNodes.Count + 1) / 2;
            for (int r = 0; r < rows; r++)
            {
                grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            }

            for (int i = 0; i < currentFetchedNodes.Count; i++)
            {
                var n = currentFetchedNodes[i];
                string name = n.ContainsKey("name") ? n["name"].ToString() : "未知节点";
                string country = n.ContainsKey("country") ? n["country"].ToString() : "🌐";
                string region = n.ContainsKey("region") ? n["region"].ToString() : "其他";
                string protocol = n.ContainsKey("protocol") ? n["protocol"].ToString() : "HTTP";
                string nodeId = GetCandidateNodeId(n, i);
                bool recommended = n.ContainsKey("recommended") && Convert.ToBoolean(n["recommended"]);
                bool isCustomIsp = n.ContainsKey("isCustomIsp") && Convert.ToBoolean(n["isCustomIsp"]);
                var tags = n.ContainsKey("tags") ? n["tags"] as ArrayList : null;

                int latency = nodeLatencies.ContainsKey(nodeId) ? nodeLatencies[nodeId] : (nodeLatencies.ContainsKey(name) ? nodeLatencies[name] : 0);
                string latencyLabel = nodeLatencyLabels.ContainsKey(nodeId) ? nodeLatencyLabels[nodeId] : (nodeLatencyLabels.ContainsKey(name) ? nodeLatencyLabels[name] : "尚未测速");

                Border nodeCard = new Border
                {
                    Background = new SolidColorBrush(ColCardMuted),
                    BorderBrush = new SolidColorBrush(ColBorder),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(12, 10, 12, 10),
                    Margin = new Thickness(i % 2 == 0 ? 0 : 5, 0, i % 2 == 0 ? 5 : 0, 8),
                    Cursor = Cursors.Hand
                };

                StackPanel cardSp = new StackPanel();

                // Top Line: Checkbox + Country + Name + Recommended
                Grid topL = new Grid();
                topL.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                topL.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                topL.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                CheckBox cb = new CheckBox
                {
                    IsChecked = hasCandidateSelection ? selectedCandidateNodeIds.Contains(nodeId) : recommended,
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(0, 0, 8, 0),
                    Tag = i
                };
                cb.Checked += (s, e) =>
                {
                    int channelLimit;
                    List<int> manualPorts;
                    string channelError;
                    int selectedCount = 0;
                    foreach (var item in nodeCheckBoxes) if (item.IsChecked == true) selectedCount++;
                    if (TryReadChannelSettings(out channelLimit, out manualPorts, out channelError) && selectedCount > channelLimit)
                    {
                        cb.IsChecked = false;
                        ShowToast(string.Format("最多选择 {0} 个独立通道", channelLimit));
                        return;
                    }
                    hasCandidateSelection = true;
                    selectedCandidateNodeIds.Add(nodeId);
                    UpdateSelectedNodesCount();
                    UpdateCardBorder(nodeCard, true);
                };
                cb.Unchecked += (s, e) => { hasCandidateSelection = true; selectedCandidateNodeIds.Remove(nodeId); UpdateSelectedNodesCount(); UpdateCardBorder(nodeCard, false); };
                nodeCheckBoxes.Add(cb);
                Grid.SetColumn(cb, 0);
                topL.Children.Add(cb);

                StackPanel titleSp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                titleSp.Children.Add(new TextBlock { Text = country, FontSize = 13, Margin = new Thickness(0, 0, 5, 0) });
                titleSp.Children.Add(new TextBlock { Text = name, FontSize = 12.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), TextTrimming = TextTrimming.CharacterEllipsis });
                Grid.SetColumn(titleSp, 1);
                topL.Children.Add(titleSp);

                StackPanel cardActions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                if (recommended)
                {
                    Border recPill = new Border { Background = new SolidColorBrush(ColPrimaryLight), BorderBrush = new SolidColorBrush(ColPrimary), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4), Padding = new Thickness(5, 1, 5, 1), Margin = new Thickness(0, 0, 5, 0) };
                    recPill.Child = new TextBlock { Text = "⭐ 推荐", FontSize = 9.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColPrimaryDark) };
                    cardActions.Children.Add(recPill);
                }
                Button pingOneButton = CreateButton("⚡", ColPrimaryLight, new SolidColorBrush(ColPrimaryDark), 12, true);
                pingOneButton.Width = 26;
                pingOneButton.Height = 22;
                pingOneButton.Padding = new Thickness(2, 0, 2, 0);
                pingOneButton.ToolTip = isCustomIsp ? "测试住宅节点完整中转链路" : "测试此节点延迟";
                pingOneButton.Click += (s, e) => { e.Handled = true; PingSingleCandidateNode(n, nodeId, pingOneButton); };
                candidatePingButtons.Add(pingOneButton);
                cardActions.Children.Add(pingOneButton);
                Grid.SetColumn(cardActions, 2);
                topL.Children.Add(cardActions);
                cardSp.Children.Add(topL);

                // Bottom Line: Tags + Protocol + Latency Pill
                Grid botL = new Grid { Margin = new Thickness(0, 6, 0, 0) };
                botL.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                botL.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                StackPanel tagsSp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                if (tags != null)
                {
                    foreach (var tag in tags)
                    {
                        string tStr = tag.ToString();
                        Border tagPill = new Border { Background = new SolidColorBrush(ColCard), BorderBrush = new SolidColorBrush(ColBorder), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4), Padding = new Thickness(4, 1, 4, 1), Margin = new Thickness(0, 0, 4, 0) };
                        tagPill.Child = new TextBlock { Text = tStr, FontSize = 9.5, Foreground = new SolidColorBrush(ColTextMuted) };
                        tagsSp.Children.Add(tagPill);
                    }
                }

                Border protoPill = new Border { Background = new SolidColorBrush(ColCard), CornerRadius = new CornerRadius(4), Padding = new Thickness(4, 1, 4, 1) };
                protoPill.Child = new TextBlock { Text = protocol, FontSize = 9, Foreground = new SolidColorBrush(ColTextMuted) };
                tagsSp.Children.Add(protoPill);
                Grid.SetColumn(tagsSp, 0);
                botL.Children.Add(tagsSp);

                // Latency Badge
                Border latPill = new Border
                {
                    Background = new SolidColorBrush(latency > 0 ? (latency < 150 ? System.Windows.Media.Color.FromArgb(30, 34, 197, 94) : System.Windows.Media.Color.FromArgb(30, 245, 158, 11)) : (latency < 0 ? System.Windows.Media.Color.FromArgb(30, 239, 68, 68) : System.Windows.Media.Color.FromArgb(20, 148, 163, 184))),
                    CornerRadius = new CornerRadius(4),
                    Padding = new Thickness(5, 1, 5, 1)
                };
                string latText;
                System.Windows.Media.Color latCol;
                if (latency > 0)
                {
                    latText = string.IsNullOrEmpty(latencyLabel) || latencyLabel == "尚未测速" ? string.Format("节点延迟 {0}ms", latency) : latencyLabel;
                    latCol = latency < 150 ? ColGreen : ColAmber;
                }
                else if (latency < 0)
                {
                    latText = string.IsNullOrEmpty(latencyLabel) ? "节点测速超时" : latencyLabel;
                    latCol = ColRed;
                }
                else
                {
                    latText = "尚未测速";
                    latCol = ColTextMuted;
                }

                TextBlock latencyText = new TextBlock { Text = latText, FontSize = 9.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(latCol) };
                latPill.Child = latencyText;
                nodeLatencyPills[nodeId] = latPill;
                nodeLatencyTexts[nodeId] = latencyText;
                Grid.SetColumn(latPill, 1);
                botL.Children.Add(latPill);

                cardSp.Children.Add(botL);
                nodeCard.Child = cardSp;

                UpdateCardBorder(nodeCard, cb.IsChecked == true);

                nodeCard.MouseLeftButtonUp += (s, e) =>
                {
                    if (e.OriginalSource != cb)
                    {
                        cb.IsChecked = !cb.IsChecked;
                    }
                };

                Grid.SetRow(nodeCard, i / 2);
                Grid.SetColumn(nodeCard, i % 2);
                grid.Children.Add(nodeCard);
            }

            panelAvailableNodesList.Children.Add(grid);
            UpdateCandidatePingButtonStates();
            UpdateSelectedNodesCount();
        }

        private void UpdateCardBorder(Border b, bool isChecked)
        {
            if (b == null) return;
            b.BorderBrush = isChecked ? new SolidColorBrush(ColPrimary) : new SolidColorBrush(ColBorder);
        }

        private void PingAllCandidateNodes()
        {
            if (currentFetchedNodes.Count == 0 || isCandidatePingRunning || activeSinglePingButtons.Count > 0) return;
            isCandidatePingRunning = true;
            if (btnPingCandidateNodes != null)
            {
                btnPingCandidateNodes.IsEnabled = false;
                btnPingCandidateNodes.Content = "刷新中 0/" + currentFetchedNodes.Count.ToString();
            }
            UpdateCandidatePingButtonStates();
            txtProxySyncStatus.Text = "正在优先测速推荐节点，随后每批刷新 5 个...";
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            List<Dictionary<string, object>> orderedNodes = new List<Dictionary<string, object>>();
            foreach (var node in currentFetchedNodes)
                if (node.ContainsKey("recommended") && Convert.ToBoolean(node["recommended"])) orderedNodes.Add(node);
            foreach (var node in currentFetchedNodes)
                if (!node.ContainsKey("recommended") || !Convert.ToBoolean(node["recommended"])) orderedNodes.Add(node);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                int success = 0;
                int failed = 0;
                int unavailable = 0;
                try
                {
                    for (int offset = 0; offset < orderedNodes.Count; offset += 5)
                    {
                        List<Dictionary<string, object>> batch = orderedNodes.GetRange(offset, Math.Min(5, orderedNodes.Count - offset));
                        var payload = new Dictionary<string, object>();
                        payload["scope"] = "candidates";
                        payload["backend"] = currentNetworkBackend;
                        payload["nodes"] = batch;
                        try
                        {
                            string res = SendApiPost("api/network/ping", jsonSerializer.Serialize(payload), 40000);
                            var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                            var summary = dict != null && dict.ContainsKey("summary") ? dict["summary"] as Dictionary<string, object> : null;
                            if (summary != null)
                            {
                                int count = 0;
                                if (summary.ContainsKey("success") && int.TryParse(summary["success"].ToString(), out count)) success += count;
                                if (summary.ContainsKey("failed") && int.TryParse(summary["failed"].ToString(), out count)) failed += count;
                                if (summary.ContainsKey("inactive") && int.TryParse(summary["inactive"].ToString(), out count)) unavailable += count;
                            }
                            int completed = Math.Min(offset + batch.Count, orderedNodes.Count);
                            Dispatcher.Invoke((Action)delegate
                            {
                                ApplyCandidatePingBatch(dict);
                                txtProxySyncStatus.Text = string.Format("正在刷新全部节点延迟... {0}/{1}", completed, orderedNodes.Count);
                                if (btnPingCandidateNodes != null) btnPingCandidateNodes.Content = string.Format("刷新中 {0}/{1}", completed, orderedNodes.Count);
                            });
                        }
                        catch
                        {
                            failed += batch.Count;
                            Dispatcher.Invoke((Action)delegate
                            {
                                foreach (var node in batch)
                                {
                                    string key = GetCandidateNodeId(node, 0);
                                    nodeLatencies[key] = -1;
                                    nodeLatencyLabels[key] = "测速请求失败";
                                    UpdateCandidateLatencyVisual(key);
                                }
                            });
                        }
                    }

                    Dispatcher.Invoke((Action)delegate
                    {
                        if (success > 0)
                        {
                            txtProxySyncStatus.Text = string.Format("✓ 已刷新全部 {0} 个节点：{1} 个可用，{2} 个超时", orderedNodes.Count, success, failed + unavailable);
                            txtProxySyncStatus.Foreground = new SolidColorBrush(failed + unavailable > 0 ? ColAmber : ColGreen);
                        }
                        else
                        {
                            txtProxySyncStatus.Text = unavailable > 0 ? "⚠️ 内置 Mihomo 测速接口不可用，请重新应用独立通道" : "⚠️ 全部节点测速超时";
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        }
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        txtProxySyncStatus.Text = "⚠️ 测速异常: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                    });
                }
                finally
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        isCandidatePingRunning = false;
                        if (btnPingCandidateNodes != null)
                        {
                            btnPingCandidateNodes.IsEnabled = true;
                            btnPingCandidateNodes.Content = "🔄 刷新全部延迟";
                        }
                        UpdateCandidatePingButtonStates();
                    });
                }
            });
        }

        private void PingSingleCandidateNode(Dictionary<string, object> node, string nodeId, Button button)
        {
            if (node == null || button == null || isCandidatePingRunning || activeSinglePingButtons.Contains(button) || activeSinglePingButtons.Count >= 5) return;
            activeSinglePingButtons.Add(button);
            string nodeName = node.ContainsKey("name") ? node["name"].ToString() : "当前节点";
            UpdateCandidatePingButtonStates();
            button.Content = "…";
            if (nodeLatencyTexts.ContainsKey(nodeId))
            {
                nodeLatencyTexts[nodeId].Text = "测速中...";
                nodeLatencyTexts[nodeId].Foreground = new SolidColorBrush(ColPrimary);
            }

            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    JavaScriptSerializer workerSerializer = new JavaScriptSerializer();
                    var payload = new Dictionary<string, object>();
                    payload["scope"] = "candidates";
                    payload["backend"] = currentNetworkBackend;
                    payload["nodes"] = new List<Dictionary<string, object>> { node };
                    string responseText = SendApiPost("api/network/ping", workerSerializer.Serialize(payload), 40000);
                    var response = workerSerializer.Deserialize<Dictionary<string, object>>(responseText);
                    Dispatcher.Invoke((Action)delegate
                    {
                        ApplyCandidatePingBatch(response);
                        int latency = nodeLatencies.ContainsKey(nodeId) ? nodeLatencies[nodeId] : -1;
                        string latencyLabel = nodeLatencyLabels.ContainsKey(nodeId) ? nodeLatencyLabels[nodeId] : string.Format("节点延迟 {0}ms", latency);
                        txtProxySyncStatus.Text = latency > 0
                            ? string.Format("✓ {0} {1}", nodeName, latencyLabel)
                            : string.Format("⚠️ {0} 节点测速超时", nodeName);
                        txtProxySyncStatus.Foreground = new SolidColorBrush(latency > 0 ? ColGreen : ColRed);
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        nodeLatencies[nodeId] = -1;
                        nodeLatencyLabels[nodeId] = "测速请求失败";
                        UpdateCandidateLatencyVisual(nodeId);
                        txtProxySyncStatus.Text = "⚠️ 单节点测速失败: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                    });
                }
                finally
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        activeSinglePingButtons.Remove(button);
                        button.Content = "⚡";
                        UpdateCandidatePingButtonStates();
                    });
                }
            });
        }

        private void UpdateCandidatePingButtonStates()
        {
            if (btnPingCandidateNodes != null) btnPingCandidateNodes.IsEnabled = !isCandidatePingRunning && activeSinglePingButtons.Count == 0;
            bool singleLimitReached = activeSinglePingButtons.Count >= 5;
            foreach (var button in candidatePingButtons)
                button.IsEnabled = !isCandidatePingRunning && !activeSinglePingButtons.Contains(button) && !singleLimitReached;
        }

        private void ApplyCandidatePingBatch(Dictionary<string, object> response)
        {
            var lats = response != null && response.ContainsKey("latencies") ? response["latencies"] as Dictionary<string, object> : null;
            var measurements = response != null && response.ContainsKey("measurements") ? response["measurements"] as Dictionary<string, object> : null;
            if (measurements == null) return;

            foreach (var kvp in measurements)
            {
                var detail = kvp.Value as Dictionary<string, object>;
                bool ok = detail != null && detail.ContainsKey("ok") && Convert.ToBoolean(detail["ok"]);
                int latency = 0;
                if (ok && lats != null && lats.ContainsKey(kvp.Key) && lats[kvp.Key] != null)
                    int.TryParse(lats[kvp.Key].ToString(), out latency);
                nodeLatencies[kvp.Key] = ok && latency > 0 ? latency : -1;
                nodeLatencyLabels[kvp.Key] = detail != null && detail.ContainsKey("label") ? detail["label"].ToString() : (ok ? "节点测速" : "节点测速超时");
                UpdateCandidateLatencyVisual(kvp.Key);
            }
        }

        private void UpdateCandidateLatencyVisual(string nodeId)
        {
            if (!nodeLatencyPills.ContainsKey(nodeId) || !nodeLatencyTexts.ContainsKey(nodeId)) return;
            int latency = nodeLatencies.ContainsKey(nodeId) ? nodeLatencies[nodeId] : 0;
            string label = nodeLatencyLabels.ContainsKey(nodeId) ? nodeLatencyLabels[nodeId] : "尚未测速";
            Border pill = nodeLatencyPills[nodeId];
            TextBlock text = nodeLatencyTexts[nodeId];
            if (latency > 0)
            {
                pill.Background = new SolidColorBrush(latency < 150 ? System.Windows.Media.Color.FromArgb(30, 34, 197, 94) : System.Windows.Media.Color.FromArgb(30, 245, 158, 11));
                text.Text = string.IsNullOrEmpty(label) || label == "尚未测速" ? string.Format("节点延迟 {0}ms", latency) : label;
                text.Foreground = new SolidColorBrush(latency < 150 ? ColGreen : ColAmber);
            }
            else if (latency < 0)
            {
                pill.Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(30, 239, 68, 68));
                text.Text = string.IsNullOrEmpty(label) ? "节点测速超时" : label;
                text.Foreground = new SolidColorBrush(ColRed);
            }
            else
            {
                pill.Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(20, 148, 163, 184));
                text.Text = "尚未测速";
                text.Foreground = new SolidColorBrush(ColTextMuted);
            }
        }

        private void PingEgressChannels()
        {
            if (currentEgressPlanList == null || currentEgressPlanList.Count == 0) return;
            txtProxySyncStatus.Text = "正在测试独立通道出口延迟...";
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            var requestPayload = new Dictionary<string, object>();
            requestPayload["scope"] = "egress";
            requestPayload["nodes"] = currentEgressPlanList;
            string reqBody = jsonSerializer.Serialize(requestPayload);
            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost("api/network/ping", reqBody);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    var lats = dict != null && dict.ContainsKey("latencies") ? dict["latencies"] as Dictionary<string, object> : null;
                    var measurements = dict != null && dict.ContainsKey("measurements") ? dict["measurements"] as Dictionary<string, object> : null;
                    var summary = dict != null && dict.ContainsKey("summary") ? dict["summary"] as Dictionary<string, object> : null;

                    if (lats != null)
                    {
                        Dispatcher.Invoke((Action)delegate
                        {
                            foreach (var kvp in lats)
                            {
                                if (kvp.Value == null) egressLatencies[kvp.Key] = 0;
                                else
                                {
                                    int val = 0;
                                    if (int.TryParse(kvp.Value.ToString(), out val)) egressLatencies[kvp.Key] = val;
                                }
                            }
                            if (measurements != null)
                            {
                                foreach (var kvp in measurements)
                                {
                                    var detail = kvp.Value as Dictionary<string, object>;
                                    if (detail != null && detail.ContainsKey("label")) egressLatencyLabels[kvp.Key] = detail["label"].ToString();
                                }
                            }

                            int succ = 0, fail = 0;
                            if (summary != null)
                            {
                                if (summary.ContainsKey("success")) int.TryParse(summary["success"].ToString(), out succ);
                                if (summary.ContainsKey("failed")) int.TryParse(summary["failed"].ToString(), out fail);
                            }

                            if (succ > 0 && fail == 0)
                            {
                                txtProxySyncStatus.Text = string.Format("✓ 已通过各 Listener 实测全链路延迟 ({0} 个通道正常)", succ);
                                txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                            }
                            else if (succ > 0 && fail > 0)
                            {
                                txtProxySyncStatus.Text = string.Format("⚠ 测速完成：{0} 个通道正常，{1} 个通道异常", succ, fail);
                                txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                            }
                            else
                            {
                                txtProxySyncStatus.Text = "⚠️ 独立通道测速失败，端口可能未正常监听";
                                txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                            }

                            RenderEgressPlanCards(currentEgressPlanList);
                        });
                    }
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        txtProxySyncStatus.Text = "⚠️ 测速异常: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                    });
                }
            });
        }

        private void SelectRecommendedOnly()
        {
            for (int i = 0; i < nodeCheckBoxes.Count; i++)
            {
                bool isRec = currentFetchedNodes.Count > i && currentFetchedNodes[i].ContainsKey("recommended") && Convert.ToBoolean(currentFetchedNodes[i]["recommended"]);
                nodeCheckBoxes[i].IsChecked = isRec;
            }
            UpdateSelectedNodesCount();
        }

        private void SelectAllNodes(bool check)
        {
            foreach (var cb in nodeCheckBoxes)
            {
                cb.IsChecked = check;
            }
            UpdateSelectedNodesCount();
        }

        private void UpdateSelectedNodesCount()
        {
            int selectedCount = 0;
            foreach (var cb in nodeCheckBoxes)
            {
                if (cb.IsChecked == true) selectedCount++;
            }
            if (btnPreparePlan != null)
            {
                string action = currentNetworkBackend == "embedded-mihomo"
                    ? "⚡ 使用内置 Mihomo 应用独立通道"
                    : "📋 生成西游云覆写脚本";
                int channelLimit;
                List<int> manualPorts;
                string channelError;
                string limitText = TryReadChannelSettings(out channelLimit, out manualPorts, out channelError) ? channelLimit.ToString() : "?";
                btnPreparePlan.Content = string.Format("{0}（已选 {1} / 上限 {2}）", action, selectedCount, limitText);
            }
        }

        
        private void PrepareSelectedNodesPlan()
        {
            int channelLimit;
            List<int> manualPorts;
            string channelError;
            if (!TryReadChannelSettings(out channelLimit, out manualPorts, out channelError))
            {
                MessageBox.Show(channelError, "端口设置有误", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            List<Dictionary<string, object>> selectedList = new List<Dictionary<string, object>>();
            for (int i = 0; i < nodeCheckBoxes.Count; i++)
            {
                if (nodeCheckBoxes[i].IsChecked == true && i < currentFetchedNodes.Count)
                {
                    selectedList.Add(currentFetchedNodes[i]);
                }
            }

            if (selectedList.Count == 0)
            {
                MessageBox.Show("请至少勾选 1 个可用节点后再应用独立通道！", "提示", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            if (selectedList.Count > channelLimit)
            {
                MessageBox.Show(string.Format("当前独立通道上限为 {0}，请减少勾选节点或先调整通道数量。", channelLimit), "提示", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            int generation = Interlocked.Increment(ref hotApplyGeneration);
            isHotApplyRunning = true;
            string subUrl = txtProxySubUrl != null ? txtProxySubUrl.Text.Trim() : "";
            txtProxySyncStatus.Text = currentNetworkBackend == "embedded-mihomo"
                ? string.Format("正在为 {0} 个节点启动内置 Mihomo 并验证真实出口...", selectedList.Count)
                : string.Format("正在为 {0} 个节点生成西游云热应用脚本...", selectedList.Count);
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);
            UpdateActivationStepButtons();

            var requestPayload = new Dictionary<string, object>();
            requestPayload["selectedNodes"] = selectedList;
            requestPayload["backend"] = currentNetworkBackend;
            requestPayload["subscriptionUrl"] = subUrl;
            requestPayload["customNodes"] = customSingleNodes;
            requestPayload["channelLimit"] = channelLimit;
            requestPayload["manualPorts"] = manualPorts;
            string reqBody = jsonSerializer.Serialize(requestPayload);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                string scriptCode = "";
                try
                {
                    string prepareText = SendApiPost("api/network/prepare-plan", reqBody, 120000);
                    if (generation != hotApplyGeneration) return;
                    var prepareResult = jsonSerializer.Deserialize<Dictionary<string, object>>(prepareText);
                    string resultBackend = prepareResult != null && prepareResult.ContainsKey("backend") ? prepareResult["backend"].ToString() : "xiyouyun";
                    if (resultBackend == "embedded-mihomo")
                    {
                        var activePlan = prepareResult.ContainsKey("egressPlan") ? prepareResult["egressPlan"] as ArrayList : null;
                        string activeMessage = prepareResult.ContainsKey("message") ? prepareResult["message"].ToString() : "内置 Mihomo 独立通道已生效";
                        Dispatcher.Invoke((Action)delegate
                        {
                            if (generation != hotApplyGeneration) return;
                            currentActivationState = "active";
                            currentActiveEgressPlanList = activePlan;
                            currentPendingEgressPlanList = null;
                            currentEgressPlanList = activePlan;
                            isHotApplyRunning = false;
                            txtProxySyncStatus.Text = "✓ " + activeMessage;
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                            UpdateActivationStepButtons();
                            RenderEgressPlanCards(activePlan);
                            ShowToast("✓ 内置 Mihomo 独立通道已生效");
                        });
                        return;
                    }
                    var pendingPlan = prepareResult != null && prepareResult.ContainsKey("pendingEgressPlan")
                        ? prepareResult["pendingEgressPlan"] as ArrayList
                        : null;

                    string stageText = SendApiPost("api/network/stage-hot-apply", "{}", 30000);
                    if (generation != hotApplyGeneration) return;
                    var stageResult = jsonSerializer.Deserialize<Dictionary<string, object>>(stageText);
                    scriptCode = stageResult != null && stageResult.ContainsKey("scriptCode")
                        ? stageResult["scriptCode"].ToString()
                        : "";
                    if (string.IsNullOrEmpty(scriptCode)) throw new Exception("西游云热应用脚本为空");

                    Dispatcher.Invoke((Action)delegate
                    {
                        if (generation != hotApplyGeneration) return;
                        SetClipboardTextWithRetry(scriptCode);
                        currentActivationState = "awaiting_save";
                        currentPendingEgressPlanList = pendingPlan;
                        currentEgressPlanList = pendingPlan;
                        isHotApplyRunning = false;
                        txtProxySyncStatus.Text = "脚本已复制。请在西游云打开：设置 → 脚本 → Antigravity多端口并发代理脚本 → 编辑，按 Ctrl+A、Ctrl+V 后保存；首次使用若没有该脚本，请按 + 新建同名脚本。";
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                        UpdateActivationStepButtons();
                        RenderEgressPlanCards(pendingPlan);
                        ShowToast("脚本已复制，请到西游云脚本编辑器粘贴并保存");
                        FocusXiyouWindow();
                    });

                    string lastMessage = "";
                    DateTime deadline = DateTime.Now.AddMinutes(5);
                    while (DateTime.Now < deadline && generation == hotApplyGeneration)
                    {
                        Thread.Sleep(1000);
                        Dictionary<string, object> readiness = null;
                        try
                        {
                            string readinessText = SendApiGet("api/network/activation-readiness", 7000);
                            readiness = jsonSerializer.Deserialize<Dictionary<string, object>>(readinessText);
                        }
                        catch
                        {
                            continue;
                        }

                        if (readiness == null) continue;
                        string readinessMessage = readiness.ContainsKey("message") ? readiness["message"].ToString() : "等待西游云保存脚本";
                        bool ready = readiness.ContainsKey("ready") && Convert.ToBoolean(readiness["ready"]);
                        if (readinessMessage != lastMessage)
                        {
                            lastMessage = readinessMessage;
                            Dispatcher.BeginInvoke((Action)delegate
                            {
                                if (generation != hotApplyGeneration) return;
                                txtProxySyncStatus.Text = "⏳ " + readinessMessage;
                                txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                            });
                        }
                        if (!ready) continue;

                        Dispatcher.Invoke((Action)delegate
                        {
                            if (generation != hotApplyGeneration) return;
                            isHotApplyRunning = true;
                            txtProxySyncStatus.Text = "已检测到脚本和端口生效，正在验证各端口真实出口...";
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);
                            UpdateActivationStepButtons();
                        });

                        string verifyText = SendApiPost("api/network/verify-activation", "{}", 120000);
                        if (generation != hotApplyGeneration) return;
                        var verifyResult = jsonSerializer.Deserialize<Dictionary<string, object>>(verifyText);
                        var activePlan = verifyResult != null && verifyResult.ContainsKey("egressPlan")
                            ? verifyResult["egressPlan"] as ArrayList
                            : null;
                        string verifyMessage = verifyResult != null && verifyResult.ContainsKey("message")
                            ? verifyResult["message"].ToString()
                            : "独立出口通道已生效";

                        Dispatcher.Invoke((Action)delegate
                        {
                            if (generation != hotApplyGeneration) return;
                            currentActivationState = "active";
                            currentActiveEgressPlanList = activePlan;
                            currentEgressPlanList = activePlan;
                            currentPendingEgressPlanList = null;
                            txtProxySyncStatus.Text = "✓ " + verifyMessage;
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                            ClearClipboardIfUnchanged(scriptCode);
                            UpdateActivationStepButtons();
                            RenderEgressPlanCards(activePlan);
                            ShowToast("✓ 独立出口通道已自动验证并生效");
                        });
                        return;
                    }

                    if (generation == hotApplyGeneration)
                    {
                        Dispatcher.Invoke((Action)delegate
                        {
                            if (generation != hotApplyGeneration) return;
                            txtProxySyncStatus.Text = "尚未检测到西游云保存新脚本。脚本仍在剪贴板中；完成粘贴并保存后，可再次点击“一键应用独立通道”。";
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                        });
                    }
                }
                catch (Exception ex)
                {
                    if (generation != hotApplyGeneration) return;
                    Dispatcher.Invoke((Action)delegate
                    {
                        if (generation != hotApplyGeneration) return;
                        currentActivationState = "failed";
                        txtProxySyncStatus.Text = "⚠️ 应用独立通道失败: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        UpdateActivationStepButtons();
                    });
                }
                finally
                {
                    if (generation == hotApplyGeneration)
                    {
                        Dispatcher.BeginInvoke((Action)delegate
                        {
                            if (generation != hotApplyGeneration) return;
                            isHotApplyRunning = false;
                            UpdateActivationStepButtons();
                        });
                    }
                }
            });
        }

        private void PrepareSelectedNodesPlanLegacy()
        {
            List<Dictionary<string, object>> selectedList = new List<Dictionary<string, object>>();
            for (int i = 0; i < nodeCheckBoxes.Count; i++)
            {
                if (nodeCheckBoxes[i].IsChecked == true && i < currentFetchedNodes.Count)
                {
                    selectedList.Add(currentFetchedNodes[i]);
                }
            }

            if (selectedList.Count == 0)
            {
                MessageBox.Show("请至少勾选 1 个可用节点后再生成独立通道计划！", "提示", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            string subUrl = txtProxySubUrl != null ? txtProxySubUrl.Text.Trim() : "";
            txtProxySyncStatus.Text = string.Format("正在为选中的 {0} 个节点规划稳定端口并生成配置脚本...", selectedList.Count);
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            var requestPayload = new Dictionary<string, object>();
            requestPayload["selectedNodes"] = selectedList;
            requestPayload["subscriptionUrl"] = subUrl;
            requestPayload["customNodes"] = customSingleNodes;
            string reqBody = jsonSerializer.Serialize(requestPayload);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost("api/network/prepare-plan", reqBody);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    var pendingPlan = dict != null && dict.ContainsKey("pendingEgressPlan") ? dict["pendingEgressPlan"] as ArrayList : null;
                    bool xiyouRunning = dict != null && dict.ContainsKey("xiyouRunning") && Convert.ToBoolean(dict["xiyouRunning"]);
                    string msg = dict != null && dict.ContainsKey("message") ? dict["message"].ToString() : "计划已生成";

                    Dispatcher.Invoke((Action)delegate
                    {
                        currentActivationState = "prepared";
                        currentPendingEgressPlanList = pendingPlan;
                        txtProxySyncStatus.Text = "① " + msg;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColAmber);
                        UpdateActivationStepButtons();
                        RenderEgressPlanCards(pendingPlan);
                        ShowToast("① 计划已生成，请退出西游云后执行安全写入");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        txtProxySyncStatus.Text = "⚠️ 生成计划失败: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                    });
                }
            });
        }

        private void CommitPendingXiyouScriptAction()
        {
            MessageBoxResult confirm = MessageBox.Show(
                "安全写入前必须从西游云托盘菜单彻底退出客户端。\n\n确认西游云已经完全退出吗？",
                "写入西游云覆写脚本",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (confirm != MessageBoxResult.Yes) return;

            txtProxySyncStatus.Text = "正在检查西游云运行状态并执行安全写入...";
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost("api/network/commit-pending", "{}");
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    string msg = dict != null && dict.ContainsKey("message") ? dict["message"].ToString() : "写入成功";

                    Dispatcher.Invoke((Action)delegate
                    {
                        currentActivationState = "waiting_restart";
                        txtProxySyncStatus.Text = "② " + msg;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);
                        UpdateActivationStepButtons();
                        RenderEgressPlanCards(currentPendingEgressPlanList);
                        ShowToast("② 配置已写入！请打开西游云");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        txtProxySyncStatus.Text = "⚠️ " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        MessageBox.Show(ex.Message, "西游云安全写入提示", MessageBoxButton.OK, MessageBoxImage.Warning);
                    });
                }
            });
        }

        private void VerifyPendingActivationAction()
        {
            txtProxySyncStatus.Text = "正在全面验证西游云核心、端口监听及端到端真实出口国家 (TW/SG/US/JP)...";
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost("api/network/verify-activation", "{}");
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    var activePlan = dict != null && dict.ContainsKey("egressPlan") ? dict["egressPlan"] as ArrayList : null;
                    string msg = dict != null && dict.ContainsKey("message") ? dict["message"].ToString() : "验证成功";

                    Dispatcher.Invoke((Action)delegate
                    {
                        currentActivationState = "active";
                        currentActiveEgressPlanList = activePlan;
                        currentEgressPlanList = activePlan;
                        currentPendingEgressPlanList = null;
                        txtProxySyncStatus.Text = "✓ " + msg;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                        UpdateActivationStepButtons();
                        RenderEgressPlanCards(activePlan);
                        ShowToast("✓ 验证成功，独立出口通道已完全解锁！");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        currentActivationState = "failed";
                        txtProxySyncStatus.Text = "❌ 验证失败: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        UpdateActivationStepButtons();
                        MessageBox.Show(ex.Message, "出口通道验证未通过", MessageBoxButton.OK, MessageBoxImage.Error);
                    });
                }
            });
        }

        private void RollbackPendingXiyouScriptAction()
        {
            MessageBoxResult confirm = MessageBox.Show(
                "恢复备份前必须彻底退出西游云，否则西游云可能再次覆盖配置。\n\n确认已经退出西游云并继续恢复吗？",
                "恢复西游云配置",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (confirm != MessageBoxResult.Yes) return;

            txtProxySyncStatus.Text = "正在恢复本次写入前的西游云配置...";
            txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost("api/network/rollback-pending", "{}");
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    string msg = dict != null && dict.ContainsKey("message") ? dict["message"].ToString() : "已恢复备份";

                    Dispatcher.Invoke((Action)delegate
                    {
                        currentActivationState = "inactive";
                        currentPendingEgressPlanList = null;
                        currentActiveEgressPlanList = null;
                        currentEgressPlanList = null;
                        txtProxySyncStatus.Text = "✓ " + msg;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColGreen);
                        UpdateActivationStepButtons();
                        RenderEgressPlanCards(null);
                        ShowToast("已恢复西游云写入前备份");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        txtProxySyncStatus.Text = "⚠️ 恢复备份失败: " + ex.Message;
                        txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        MessageBox.Show(ex.Message, "恢复西游云配置失败", MessageBoxButton.OK, MessageBoxImage.Error);
                    });
                }
            });
        }

        private void UpdateActivationStepButtons()
        {
            if (btnPreparePlan == null || btnCommitPending == null || btnVerifyActivation == null || btnRollbackActivation == null) return;

            btnPreparePlan.IsEnabled = !isHotApplyRunning;
            btnPreparePlan.Background = new SolidColorBrush(isHotApplyRunning ? ColCardMuted : ColPrimary);
            btnPreparePlan.Foreground = isHotApplyRunning ? new SolidColorBrush(ColTextMuted) : System.Windows.Media.Brushes.White;
            btnCommitPending.IsEnabled = false;
            btnVerifyActivation.IsEnabled = false;
            btnRollbackActivation.IsEnabled = currentActivationState == "awaiting_save" || currentActivationState == "waiting_restart" || currentActivationState == "failed";
            btnRollbackActivation.Background = btnRollbackActivation.IsEnabled ? new SolidColorBrush(ColRed) : new SolidColorBrush(ColCardMuted);
            btnRollbackActivation.Foreground = btnRollbackActivation.IsEnabled ? System.Windows.Media.Brushes.White : new SolidColorBrush(ColTextMuted);

            if (btnCommitPending.Visibility == Visibility.Collapsed && btnVerifyActivation.Visibility == Visibility.Collapsed) return;

            if (currentActivationState == "inactive")
            {
                btnPreparePlan.Background = new SolidColorBrush(ColPrimary);
                btnPreparePlan.Foreground = System.Windows.Media.Brushes.White;
                btnCommitPending.Background = new SolidColorBrush(ColCardMuted);
                btnCommitPending.Foreground = new SolidColorBrush(ColTextMuted);
                btnVerifyActivation.Background = new SolidColorBrush(ColCardMuted);
                btnVerifyActivation.Foreground = new SolidColorBrush(ColTextMuted);
            }
            else if (currentActivationState == "prepared")
            {
                btnPreparePlan.Background = new SolidColorBrush(ColPrimary);
                btnPreparePlan.Foreground = System.Windows.Media.Brushes.White;
                btnCommitPending.Background = new SolidColorBrush(ColAmber);
                btnCommitPending.Foreground = System.Windows.Media.Brushes.White;
                btnVerifyActivation.Background = new SolidColorBrush(ColCardMuted);
                btnVerifyActivation.Foreground = new SolidColorBrush(ColTextMuted);
            }
            else if (currentActivationState == "waiting_restart")
            {
                btnPreparePlan.Background = new SolidColorBrush(ColCardMuted);
                btnPreparePlan.Foreground = new SolidColorBrush(ColTextMuted);
                btnCommitPending.Background = new SolidColorBrush(ColCardMuted);
                btnCommitPending.Foreground = new SolidColorBrush(ColTextMain);
                btnVerifyActivation.Background = new SolidColorBrush(ColPrimary);
                btnVerifyActivation.Foreground = System.Windows.Media.Brushes.White;
            }
            else if (currentActivationState == "active")
            {
                btnPreparePlan.Background = new SolidColorBrush(ColCardMuted);
                btnPreparePlan.Foreground = new SolidColorBrush(ColTextMain);
                btnCommitPending.Background = new SolidColorBrush(ColCardMuted);
                btnCommitPending.Foreground = new SolidColorBrush(ColTextMuted);
                btnVerifyActivation.Background = new SolidColorBrush(ColGreen);
                btnVerifyActivation.Foreground = System.Windows.Media.Brushes.White;
            }
            else if (currentActivationState == "failed")
            {
                btnPreparePlan.Background = new SolidColorBrush(ColCardMuted);
                btnPreparePlan.Foreground = new SolidColorBrush(ColTextMain);
                btnCommitPending.Background = new SolidColorBrush(ColCardMuted);
                btnCommitPending.Foreground = new SolidColorBrush(ColTextMuted);
                btnVerifyActivation.Background = new SolidColorBrush(ColCardMuted);
                btnVerifyActivation.Foreground = new SolidColorBrush(ColTextMuted);
            }
        }

        private void ApplySelectedNodesToEgress()
        {
            PrepareSelectedNodesPlan();
        }

        private void LoadProxySettingsView()
        {
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    string res = SendApiGet("api/network/settings");
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    if (dict != null)
                    {
                        var ns = dict.ContainsKey("networkSettings") ? dict["networkSettings"] as Dictionary<string, object> : null;
                        var egressPlan = dict.ContainsKey("egressPlan") ? dict["egressPlan"] as ArrayList : null;

                        Dispatcher.Invoke((Action)delegate
                        {
                            if (ns != null)
                            {
                                var activation = ns.ContainsKey("activation") ? ns["activation"] as Dictionary<string, object> : null;
                                if (activation != null && activation.ContainsKey("state"))
                                {
                                    currentActivationState = activation["state"].ToString();
                                }
                                else
                                {
                                    currentActivationState = (egressPlan != null && egressPlan.Count > 0) ? "active" : "inactive";
                                }
                                currentPendingEgressPlanList = ns.ContainsKey("pendingEgressPlan") ? ns["pendingEgressPlan"] as ArrayList : null;
                                currentActiveEgressPlanList = egressPlan;
                                currentEgressPlanList = currentActivationState == "prepared" || currentActivationState == "awaiting_save" || currentActivationState == "waiting_restart"
                                    ? (currentPendingEgressPlanList != null && currentPendingEgressPlanList.Count > 0 ? currentPendingEgressPlanList : egressPlan)
                                    : egressPlan;
                                UpdateActivationStepButtons();
                                string mode = ns.ContainsKey("mode") ? ns["mode"].ToString() : "isolated";
                                if (mode == "default") rbProxyModeDefault.IsChecked = true;
                                else rbProxyModeIsolated.IsChecked = true;

                                currentNetworkBackend = "embedded-mihomo";

                                if (ns.ContainsKey("channelLimit") && txtChannelLimit != null)
                                    txtChannelLimit.Text = ns["channelLimit"].ToString();
                                var savedManualPorts = ns.ContainsKey("manualPorts") ? ns["manualPorts"] as ArrayList : null;
                                if (txtManualPorts != null)
                                {
                                    List<string> portTexts = new List<string>();
                                    if (savedManualPorts != null)
                                    {
                                        foreach (var port in savedManualPorts) portTexts.Add(port.ToString());
                                    }
                                    txtManualPorts.Text = string.Join(", ", portTexts.ToArray());
                                    chkManualPorts.IsChecked = portTexts.Count > 0;
                                    txtManualPorts.IsEnabled = portTexts.Count > 0;
                                }
                                UpdateChannelPortPreview();

                                if (ns.ContainsKey("subscriptionUrl")) txtProxySubUrl.Text = ns["subscriptionUrl"].ToString();

                                currentFetchedNodes.Clear();
                                var cachedNodes = ns.ContainsKey("candidateNodes") ? ns["candidateNodes"] as ArrayList : null;
                                if (cachedNodes != null)
                                {
                                    foreach (var item in cachedNodes)
                                    {
                                        var node = item as Dictionary<string, object>;
                                        if (node != null) currentFetchedNodes.Add(node);
                                    }
                                }

                                nodeLatencies.Clear();
                                nodeLatencyLabels.Clear();
                                var cachedMeasurements = ns.ContainsKey("nodeMeasurements") ? ns["nodeMeasurements"] as Dictionary<string, object> : null;
                                if (cachedMeasurements != null)
                                {
                                    foreach (var kvp in cachedMeasurements)
                                    {
                                        var detail = kvp.Value as Dictionary<string, object>;
                                        if (detail == null) continue;
                                        int value = 0;
                                        bool ok = detail.ContainsKey("ok") && Convert.ToBoolean(detail["ok"]);
                                        if (ok && detail.ContainsKey("valueMs") && detail["valueMs"] != null) int.TryParse(detail["valueMs"].ToString(), out value);
                                        nodeLatencies[kvp.Key] = ok && value > 0 ? value : -1;
                                        nodeLatencyLabels[kvp.Key] = detail.ContainsKey("label") ? detail["label"].ToString() : (ok ? "节点测速" : "节点测速超时");
                                    }
                                }

                                selectedCandidateNodeIds.Clear();
                                var savedSelection = ns.ContainsKey("selectedNodes") ? ns["selectedNodes"] as ArrayList : null;
                                if (savedSelection != null && savedSelection.Count > 0)
                                {
                                    for (int i = 0; i < savedSelection.Count; i++)
                                    {
                                        var selectedNode = savedSelection[i] as Dictionary<string, object>;
                                        if (selectedNode != null) selectedCandidateNodeIds.Add(GetCandidateNodeId(selectedNode, i));
                                    }
                                }
                                else
                                {
                                    for (int i = 0; i < currentFetchedNodes.Count; i++)
                                    {
                                        var candidate = currentFetchedNodes[i];
                                        if (candidate.ContainsKey("recommended") && Convert.ToBoolean(candidate["recommended"])) selectedCandidateNodeIds.Add(GetCandidateNodeId(candidate, i));
                                    }
                                }
                                hasCandidateSelection = true;

                                if (ns.ContainsKey("customNodes"))
                                {
                                    var cList = ns["customNodes"] as ArrayList;
                                    if (cList != null && cList.Count > 0)
                                    {
                                        customSingleNodes.Clear();
                                        foreach (var ci in cList)
                                        {
                                            var cd = ci as Dictionary<string, object>;
                                            if (cd != null) customSingleNodes.Add(cd);
                                        }
                                        RenderCustomNodesList();
                                    }
                                }

                                if (ns.ContainsKey("accountSettings"))
                                {
                                    var acc = ns["accountSettings"] as Dictionary<string, object>;
                                    if (acc != null)
                                    {
                                        if (acc.ContainsKey("apiBaseUrl")) txtProxyApiBaseUrl.Text = acc["apiBaseUrl"].ToString();
                                        if (acc.ContainsKey("email")) txtProxyAccountEmail.Text = acc["email"].ToString();
                                        if (acc.ContainsKey("password")) txtProxyAccountPassword.Password = acc["password"].ToString();
                                    }
                                }

                                if (ns.ContainsKey("importMode") && ns["importMode"].ToString() == "account")
                                {
                                    rbImportAccount.IsChecked = true;
                                    panelImportSubLink.Visibility = Visibility.Collapsed;
                                    panelImportAccount.Visibility = Visibility.Visible;
                                }

                                if (currentFetchedNodes.Count > 0)
                                {
                                    cardNodeSelector.Visibility = Visibility.Visible;
                                    string lastTestText = "";
                                    DateTime lastTestAt;
                                    if (ns.ContainsKey("lastLatencyTestAt") && DateTime.TryParse(ns["lastLatencyTestAt"].ToString(), out lastTestAt))
                                        lastTestText = "，上次测速 " + lastTestAt.ToLocalTime().ToString("M月d日 HH:mm");
                                    txtNodeSelectorSummary.Text = string.Format("已从本地恢复 {0} 个节点{1}；可点击 ⚡ 单独测速，或手动刷新全部延迟：", currentFetchedNodes.Count, lastTestText);
                                    RenderAvailableNodesSelector();
                                }
                            }
                            RenderEgressPlanCards(currentEgressPlanList);
                        });
                    }
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        if (txtProxySyncStatus != null)
                        {
                            txtProxySyncStatus.Text = "加载通道失败: " + ex.Message;
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        }
                    });
                }
            });
        }

        private void RenderEgressPlanCards(ArrayList plan)
        {
            if (panelEgressCards == null) return;
            panelEgressCards.Children.Clear();
            currentEgressPlanList = plan;

            if (plan == null || plan.Count == 0)
            {
                Border emptyCard = new Border
                {
                    Background = new SolidColorBrush(ColCardMuted),
                    BorderBrush = new SolidColorBrush(ColBorder),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(16),
                    Margin = new Thickness(0, 4, 0, 0)
                };
                TextBlock tbEmp = new TextBlock
                {
                    Text = "尚未激活独立通道。勾选节点后可使用内置 Mihomo 一键应用。",
                    FontSize = 12,
                    Foreground = new SolidColorBrush(ColTextMuted),
                    HorizontalAlignment = HorizontalAlignment.Center
                };
                emptyCard.Child = tbEmp;
                panelEgressCards.Children.Add(emptyCard);
                return;
            }

            Grid grid = new Grid { Margin = new Thickness(0, 4, 0, 0) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            int rows = (plan.Count + 1) / 2;
            for (int r = 0; r < rows; r++)
            {
                grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            }

            for (int i = 0; i < plan.Count; i++)
            {
                var item = plan[i] as Dictionary<string, object>;
                if (item == null) continue;

                string country = item.ContainsKey("country") ? item["country"].ToString() : "🌐";
                string name = item.ContainsKey("name") ? item["name"].ToString() : "未知节点";
                string protocol = item.ContainsKey("protocol") ? item["protocol"].ToString() : "HTTP";
                string port = item.ContainsKey("port") ? item["port"].ToString() : "7890";
                string desc = item.ContainsKey("desc") ? item["desc"].ToString() : "";
                string egressId = item.ContainsKey("id") ? item["id"].ToString() : port;

                int lat = egressLatencies.ContainsKey(egressId) ? egressLatencies[egressId] : (egressLatencies.ContainsKey(port) ? egressLatencies[port] : 0);
                string latencyLabel = egressLatencyLabels.ContainsKey(egressId) ? egressLatencyLabels[egressId] : (egressLatencyLabels.ContainsKey(port) ? egressLatencyLabels[port] : (lat > 0 ? string.Format("通道全链路 {0}ms", lat) : "通道全链路"));

                string itemState = item.ContainsKey("state") ? item["state"].ToString() : (currentActivationState == "active" ? "active" : "inactive");
                bool isVerified = item.ContainsKey("verified") ? Convert.ToBoolean(item["verified"]) : (itemState == "active" || itemState == "active_geo_unknown");

                System.Windows.Media.Color cardBorderCol = ColBorder;
                if (itemState == "active") cardBorderCol = ColGreen;
                else if (itemState == "active_geo_unknown") cardBorderCol = ColAmber;
                else if (itemState == "failed") cardBorderCol = ColRed;
                else if (currentActivationState == "active") cardBorderCol = ColGreen;
                else if (currentActivationState == "partial") cardBorderCol = isVerified ? ColGreen : ColAmber;

                Border card = new Border
                {
                    Background = new SolidColorBrush(ColCardMuted),
                    BorderBrush = new SolidColorBrush(cardBorderCol),
                    BorderThickness = new Thickness(1.5),
                    CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(14),
                    Margin = new Thickness(i % 2 == 0 ? 0 : 5, 0, i % 2 == 0 ? 5 : 0, 10)
                };

                StackPanel cardSp = new StackPanel();
                Grid topG = new Grid();
                topG.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                topG.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                StackPanel titleL = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                titleL.Children.Add(new TextBlock { Text = country, FontSize = 14, Margin = new Thickness(0, 0, 6, 0) });
                titleL.Children.Add(new TextBlock { Text = name, FontSize = 13, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColTextMain), TextTrimming = TextTrimming.CharacterEllipsis });
                Grid.SetColumn(titleL, 0);
                topG.Children.Add(titleL);

                StackPanel rightPills = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

                if (lat != 0)
                {
                    Border latB = new Border
                    {
                        Background = new SolidColorBrush(lat > 0 ? (lat < 150 ? System.Windows.Media.Color.FromArgb(30, 34, 197, 94) : System.Windows.Media.Color.FromArgb(30, 245, 158, 11)) : System.Windows.Media.Color.FromArgb(30, 239, 68, 68)),
                        CornerRadius = new CornerRadius(4),
                        Padding = new Thickness(5, 1, 5, 1),
                        Margin = new Thickness(0, 0, 6, 0)
                    };
                    latB.Child = new TextBlock { Text = lat > 0 ? latencyLabel : "通道全链路超时", FontSize = 9.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(lat > 0 ? (lat < 150 ? ColGreen : ColAmber) : ColRed) };
                    rightPills.Children.Add(latB);
                }

                Border portPill = new Border
                {
                    Background = new SolidColorBrush(ColPrimaryLight),
                    BorderBrush = new SolidColorBrush(ColPrimary),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(5),
                    Padding = new Thickness(6, 2, 6, 2)
                };
                portPill.Child = new TextBlock { Text = "端口 " + port, FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(ColPrimaryDark) };
                rightPills.Children.Add(portPill);

                Grid.SetColumn(rightPills, 1);
                topG.Children.Add(rightPills);
                cardSp.Children.Add(topG);

                TextBlock tbSub = new TextBlock
                {
                    Text = "[" + protocol + "] " + desc,
                    FontSize = 11,
                    Foreground = new SolidColorBrush(ColTextMuted),
                    Margin = new Thickness(0, 6, 0, 0)
                };
                cardSp.Children.Add(tbSub);

                // Layer A~D 诊断指示条 (三态诚实渲染: true/false/unknown)
                var diag = item.ContainsKey("diagnostics") ? item["diagnostics"] as Dictionary<string, object> : null;
                if (diag != null || item.ContainsKey("state") || item.ContainsKey("proxyCoreOk"))
                {
                    WrapPanel diagPanel = new WrapPanel { Margin = new Thickness(0, 8, 0, 0) };

                    // 1. 节点本体
                    bool? coreOk = ReadNullableBool(item, "proxyCoreOk");
                    string coreText = coreOk.HasValue ? (coreOk.Value ? "本体 ✓" : "本体 ⚠") : "本体 ?";
                    System.Windows.Media.Color coreBg = coreOk.HasValue ? (coreOk.Value ? System.Windows.Media.Color.FromArgb(20, 34, 197, 94) : System.Windows.Media.Color.FromArgb(20, 245, 158, 11)) : System.Windows.Media.Color.FromArgb(20, 148, 163, 184);
                    System.Windows.Media.Color coreFg = coreOk.HasValue ? (coreOk.Value ? ColGreen : ColAmber) : ColTextMuted;

                    Border bCore = new Border
                    {
                        Background = new SolidColorBrush(coreBg),
                        CornerRadius = new CornerRadius(3),
                        Padding = new Thickness(4, 1, 4, 1),
                        Margin = new Thickness(0, 0, 4, 2)
                    };
                    bCore.Child = new TextBlock { Text = coreText, FontSize = 9, Foreground = new SolidColorBrush(coreFg) };
                    diagPanel.Children.Add(bCore);

                    // 2. Listener
                    bool? listOk = ReadNullableBool(item, "listenerOk");
                    string listText = listOk.HasValue ? (listOk.Value ? "端口 ✓" : "端口 ✗") : "端口 ?";
                    System.Windows.Media.Color listBg = listOk.HasValue ? (listOk.Value ? System.Windows.Media.Color.FromArgb(20, 34, 197, 94) : System.Windows.Media.Color.FromArgb(20, 239, 68, 68)) : System.Windows.Media.Color.FromArgb(20, 148, 163, 184);
                    System.Windows.Media.Color listFg = listOk.HasValue ? (listOk.Value ? ColGreen : ColRed) : ColTextMuted;

                    Border bList = new Border
                    {
                        Background = new SolidColorBrush(listBg),
                        CornerRadius = new CornerRadius(3),
                        Padding = new Thickness(4, 1, 4, 1),
                        Margin = new Thickness(0, 0, 4, 2)
                    };
                    bList.Child = new TextBlock { Text = listText, FontSize = 9, Foreground = new SolidColorBrush(listFg) };
                    diagPanel.Children.Add(bList);

                    // 3. 公网
                    bool? netOk = ReadNullableBool(item, "internetOk");
                    string netText = netOk.HasValue ? (netOk.Value ? "公网 ✓" : "公网 ✗") : "公网 ?";
                    System.Windows.Media.Color netBg = netOk.HasValue ? (netOk.Value ? System.Windows.Media.Color.FromArgb(20, 34, 197, 94) : System.Windows.Media.Color.FromArgb(20, 239, 68, 68)) : System.Windows.Media.Color.FromArgb(20, 148, 163, 184);
                    System.Windows.Media.Color netFg = netOk.HasValue ? (netOk.Value ? ColGreen : ColRed) : ColTextMuted;

                    Border bNet = new Border
                    {
                        Background = new SolidColorBrush(netBg),
                        CornerRadius = new CornerRadius(3),
                        Padding = new Thickness(4, 1, 4, 1),
                        Margin = new Thickness(0, 0, 4, 2)
                    };
                    bNet.Child = new TextBlock { Text = netText, FontSize = 9, Foreground = new SolidColorBrush(netFg) };
                    diagPanel.Children.Add(bNet);

                    // 4. Geo
                    bool? gOk = ReadNullableBool(item, "geoOk");
                    string geoLabel;
                    System.Windows.Media.Color geoBg;
                    System.Windows.Media.Color geoFg;

                    if (gOk.HasValue)
                    {
                        if (gOk.Value)
                        {
                            geoLabel = country + " ✓";
                            geoBg = System.Windows.Media.Color.FromArgb(20, 34, 197, 94);
                            geoFg = ColGreen;
                        }
                        else
                        {
                            bool isNetActive = netOk.HasValue && netOk.Value;
                            geoLabel = isNetActive ? "地区待确认" : "地区 ✗";
                            geoBg = isNetActive ? System.Windows.Media.Color.FromArgb(20, 245, 158, 11) : System.Windows.Media.Color.FromArgb(20, 239, 68, 68);
                            geoFg = isNetActive ? ColAmber : ColRed;
                        }
                    }
                    else
                    {
                        geoLabel = "地区 ?";
                        geoBg = System.Windows.Media.Color.FromArgb(20, 148, 163, 184);
                        geoFg = ColTextMuted;
                    }

                    Border bGeo = new Border
                    {
                        Background = new SolidColorBrush(geoBg),
                        CornerRadius = new CornerRadius(3),
                        Padding = new Thickness(4, 1, 4, 1),
                        Margin = new Thickness(0, 0, 4, 2)
                    };
                    bGeo.Child = new TextBlock { Text = geoLabel, FontSize = 9, Foreground = new SolidColorBrush(geoFg) };
                    diagPanel.Children.Add(bGeo);

                    cardSp.Children.Add(diagPanel);
                }

                card.Child = cardSp;
                Grid.SetRow(card, i / 2);
                Grid.SetColumn(card, i % 2);
                grid.Children.Add(card);
            }

            panelEgressCards.Children.Add(grid);
        }

        private void SaveAndSyncProxySettings()
        {
            string targetMode = (rbProxyModeDefault != null && rbProxyModeDefault.IsChecked == true) ? "default" : "isolated";
            string subUrl = txtProxySubUrl != null ? txtProxySubUrl.Text.Trim() : "";
            int channelLimit;
            List<int> manualPorts;
            string channelError;
            if (!TryReadChannelSettings(out channelLimit, out manualPorts, out channelError))
            {
                if (txtProxySyncStatus != null)
                {
                    txtProxySyncStatus.Text = "⚠️ " + channelError;
                    txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                }
                return;
            }
            if (txtProxySyncStatus != null)
            {
                txtProxySyncStatus.Text = "正在同步独立通道...";
                txtProxySyncStatus.Foreground = new SolidColorBrush(ColPrimary);
            }

            var requestPayload = new Dictionary<string, object>();
            requestPayload["mode"] = targetMode;
            requestPayload["backend"] = currentNetworkBackend;
            requestPayload["subscriptionUrl"] = subUrl;
            requestPayload["customNodes"] = customSingleNodes;
            requestPayload["channelLimit"] = channelLimit;
            requestPayload["manualPorts"] = manualPorts;
            string reqBody = jsonSerializer.Serialize(requestPayload);

            ThreadPool.QueueUserWorkItem((st) =>
            {
                try
                {
                    string res = SendApiPost("api/network/settings", reqBody);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    var egressPlan = dict != null && dict.ContainsKey("egressPlan") ? dict["egressPlan"] as ArrayList : null;
                    var activation = dict != null && dict.ContainsKey("activation") ? dict["activation"] as Dictionary<string, object> : null;
                    bool restartRequired = activation != null && activation.ContainsKey("restartRequired") && Convert.ToBoolean(activation["restartRequired"]);

                    Dispatcher.Invoke((Action)delegate
                    {
                        if (txtProxySyncStatus != null)
                        {
                            txtProxySyncStatus.Text = restartRequired
                                ? "⚠️ 配置已写入，等待西游云切换配置或重启后监听端口"
                                : "✓ 独立出口端口已监听 (" + (egressPlan != null ? egressPlan.Count.ToString() : "0") + " 个；全链路需单独测速)";
                            txtProxySyncStatus.Foreground = new SolidColorBrush(restartRequired ? ColAmber : ColGreen);
                        }
                        RenderEgressPlanCards(egressPlan);
                        ShowToast(restartRequired ? "配置已写入，等待西游云重新加载" : "✓ 独立端口已开始监听");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        if (txtProxySyncStatus != null)
                        {
                            txtProxySyncStatus.Text = "⚠️ 同步失败: " + ex.Message;
                            txtProxySyncStatus.Foreground = new SolidColorBrush(ColRed);
                        }
                    });
                }
            });
        }

        private void ShowProxyNodeSelectorDialog()
        {
            double dialogWidth = Math.Min(610, Math.Max(480, SystemParameters.WorkArea.Width - 32));
            double dialogHeight = Math.Min(470, Math.Max(380, SystemParameters.WorkArea.Height - 32));
            Window dlg = new Window
            {
                Title = "Google 账号安全登录",
                Width = dialogWidth,
                Height = dialogHeight,
                WindowStartupLocation = WindowStartupLocation.CenterOwner,
                Owner = this,
                ResizeMode = ResizeMode.NoResize,
                Background = new SolidColorBrush(System.Windows.Media.Color.FromRgb(11, 18, 32)),
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromRgb(243, 244, 246)),
                WindowStyle = WindowStyle.None,
                AllowsTransparency = false,
                ShowInTaskbar = false,
                UseLayoutRounding = true,
                SnapsToDevicePixels = true,
                FontFamily = new System.Windows.Media.FontFamily("Microsoft YaHei UI"),
                FontSize = 12,
            };
            TextOptions.SetTextRenderingMode(dlg, TextRenderingMode.ClearType);
            TextOptions.SetTextFormattingMode(dlg, TextFormattingMode.Display);
            TextOptions.SetTextHintingMode(dlg, TextHintingMode.Fixed);
            RenderOptions.SetClearTypeHint(dlg, ClearTypeHint.Enabled);
            dlg.SourceInitialized += (s, e) => EnableRoundedWindow(dlg);

            Grid root = new Grid { UseLayoutRounding = true, SnapsToDevicePixels = true };
            TextOptions.SetTextRenderingMode(root, TextRenderingMode.ClearType);
            TextOptions.SetTextFormattingMode(root, TextFormattingMode.Display);
            TextOptions.SetTextHintingMode(root, TextHintingMode.Fixed);
            RenderOptions.SetClearTypeHint(root, ClearTypeHint.Enabled);
            Border glassShell = new Border
            {
                CornerRadius = new CornerRadius(18),
                BorderThickness = new Thickness(1),
                BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(90, 255, 255, 255)),
                Background = new System.Windows.Media.LinearGradientBrush(
                    System.Windows.Media.Color.FromRgb(24, 35, 55),
                    System.Windows.Media.Color.FromRgb(11, 18, 32),
                    125)
            };
            root.Children.Add(glassShell);

            Grid glassContent = new Grid { ClipToBounds = true };
            glassContent.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            glassContent.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            glassShell.Child = glassContent;

            System.Windows.Shapes.Ellipse glowTop = new System.Windows.Shapes.Ellipse
            {
                Width = 240,
                Height = 180,
                HorizontalAlignment = HorizontalAlignment.Right,
                VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(0, -100, -50, 0),
                Fill = new SolidColorBrush(System.Windows.Media.Color.FromArgb(75, 37, 99, 235)),
                Effect = new BlurEffect { Radius = 42 },
                IsHitTestVisible = false
            };
            Grid.SetRowSpan(glowTop, 2);
            glassContent.Children.Add(glowTop);

            Grid titleBar = new Grid { Height = 52, Margin = new Thickness(18, 6, 12, 0), Cursor = Cursors.Arrow };
            titleBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            titleBar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            titleBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            Border titleIcon = new Border
            {
                Width = 30,
                Height = 30,
                CornerRadius = new CornerRadius(10),
                Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(45, 255, 255, 255)),
                BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(65, 255, 255, 255)),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock { Text = "G", FontSize = 15, FontWeight = FontWeights.Bold, Foreground = System.Windows.Media.Brushes.White, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
            };
            Grid.SetColumn(titleIcon, 0);
            titleBar.Children.Add(titleIcon);

            TextBlock windowTitle = new TextBlock
            {
                Text = "Google 账号安全登录",
                FontSize = 12.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromArgb(225, 255, 255, 255)),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(10, 0, 0, 0)
            };
            Grid.SetColumn(windowTitle, 1);
            titleBar.Children.Add(windowTitle);

            Button btnClose = CreateButton("×", System.Windows.Media.Color.FromArgb(20, 255, 255, 255), System.Windows.Media.Brushes.White, 18);
            btnClose.Width = 34;
            btnClose.Height = 32;
            btnClose.Padding = new Thickness(0);
            btnClose.ToolTip = "关闭";
            btnClose.Click += (s, e) => dlg.Close();
            Grid.SetColumn(btnClose, 2);
            titleBar.Children.Add(btnClose);
            titleBar.MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) dlg.DragMove(); };
            Grid.SetRow(titleBar, 0);
            glassContent.Children.Add(titleBar);

            Border innerGlass = new Border
            {
                Margin = new Thickness(18, 0, 18, 18),
                Padding = new Thickness(24, 20, 24, 22),
                CornerRadius = new CornerRadius(18),
                Background = new SolidColorBrush(System.Windows.Media.Color.FromRgb(40, 51, 70)),
                BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(48, 255, 255, 255)),
                BorderThickness = new Thickness(1)
            };
            RenderOptions.SetClearTypeHint(innerGlass, ClearTypeHint.Enabled);
            Grid.SetRow(innerGlass, 1);
            glassContent.Children.Add(innerGlass);

            StackPanel sp = new StackPanel();
            innerGlass.Child = sp;

            TextBlock tbTitle = new TextBlock
            {
                Text = "登录 Google 账号",
                FontSize = 20,
                FontWeight = FontWeights.Bold,
                Foreground = System.Windows.Media.Brushes.White,
                Margin = new Thickness(0, 0, 0, 6)
            };
            sp.Children.Add(tbTitle);

            TextBlock tbDesc = new TextBlock
            {
                Text = "先锁定独立出口，再打开隔离浏览器。登录凭据不会经过 Bridge。",
                FontSize = 12,
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromArgb(175, 226, 232, 240)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 0, 0, 18)
            };
            sp.Children.Add(tbDesc);

            TextBlock lblSelect = new TextBlock
            {
                Text = "独立出口",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromArgb(205, 226, 232, 240)),
                Margin = new Thickness(2, 0, 0, 7)
            };
            sp.Children.Add(lblSelect);

            ComboBox cbNodes = new ComboBox
            {
                Height = 42,
                FontSize = 12.5,
                Padding = new Thickness(10, 4, 10, 4),
                Background = new SolidColorBrush(System.Windows.Media.Color.FromArgb(225, 248, 250, 252)),
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromRgb(15, 23, 42)),
                BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(90, 147, 197, 253)),
                BorderThickness = new Thickness(1),
                Margin = new Thickness(0, 0, 0, 16)
            };

            // 动态从后端拉取西游云完整真实节点
            try
            {
                string res = SendApiGet("api/proxies/nodes");
                var list = jsonSerializer.Deserialize<ArrayList>(res);
                if (list != null && list.Count > 0)
                {
                    foreach (var item in list)
                    {
                        var dict = item as Dictionary<string, object>;
                        if (dict != null)
                        {
                            string disp = dict.ContainsKey("display") ? dict["display"].ToString() : dict["name"].ToString();
                            string name = dict["name"].ToString();
                            int port = dict.ContainsKey("port") ? Convert.ToInt32(dict["port"]) : 7890;
                            cbNodes.Items.Add(new ProxyNodeItem { Text = disp, Port = port, Name = name });
                        }
                    }
                }
            }
            catch { }

            bool isReadyForOAuth = cbNodes.Items.Count > 0;
            if (!isReadyForOAuth)
            {
                cbNodes.Items.Add("没有已验证的独立出口，请先在代理配置页应用通道");
                cbNodes.IsEnabled = false;
            }

            cbNodes.SelectedIndex = 0;
            sp.Children.Add(cbNodes);

            Border tipCard = new Border
            {
                Background = new System.Windows.Media.LinearGradientBrush(
                    System.Windows.Media.Color.FromArgb(35, 59, 130, 246),
                    System.Windows.Media.Color.FromArgb(22, 45, 212, 191),
                    0),
                BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(65, 125, 211, 252)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(14, 11, 14, 11),
                Margin = new Thickness(0, 0, 0, 18)
            };
            TextBlock tbTip = new TextBlock
            {
                Text = isReadyForOAuth
                    ? "安全确认\n① 先在 ip.sb 确认真实出口 IP\n② 确认地区正确后，再进入 Google 登录页"
                    : "⚠ 当前没有已验证的独立端口。为防止账号误走默认节点，本次登录已被禁用。",
                FontSize = 11.5,
                LineHeight = 19,
                Foreground = new SolidColorBrush(System.Windows.Media.Color.FromArgb(220, 240, 249, 255)),
                TextWrapping = TextWrapping.Wrap
            };
            tipCard.Child = tbTip;
            sp.Children.Add(tipCard);

            StackPanel btnRow = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                HorizontalAlignment = HorizontalAlignment.Right
            };

            Button btnCancel = CreateButton("取消", System.Windows.Media.Color.FromArgb(30, 255, 255, 255), new SolidColorBrush(System.Windows.Media.Color.FromRgb(226, 232, 240)), 12);
            btnCancel.Padding = new Thickness(18, 8, 18, 8);
            btnCancel.Margin = new Thickness(0, 0, 10, 0);
            btnCancel.BorderBrush = new SolidColorBrush(System.Windows.Media.Color.FromArgb(45, 255, 255, 255));
            btnCancel.BorderThickness = new Thickness(1);
            btnCancel.Click += (s, e) => dlg.Close();
            btnRow.Children.Add(btnCancel);

            Button btnConfirm = CreateButton("继续安全登录  →", ColPrimary, System.Windows.Media.Brushes.White, 12, true);
            btnConfirm.Padding = new Thickness(20, 8, 20, 8);
            btnConfirm.IsEnabled = isReadyForOAuth;
            btnConfirm.Click += (s, e) =>
            {
                var sel = cbNodes.SelectedItem as ProxyNodeItem;
                int port = sel != null ? sel.Port : 7890;
                string name = sel != null ? sel.Name : "专属静态ISP";
                dlg.Close();
                isOAuthPolling = false;
                StartOAuthLogin(port, name);
            };
            btnRow.Children.Add(btnConfirm);

            sp.Children.Add(btnRow);
            dlg.Content = root;
            dlg.ShowDialog();
        }

        private static string SerializeOAuthRequest(int proxyPort, string proxyName)
        {
            return new JavaScriptSerializer().Serialize(new Dictionary<string, object>
            {
                { "launchBrowser", true },
                { "proxyPort", proxyPort },
                { "proxyName", proxyName }
            });
        }

        private void StartOAuthLogin(int proxyPort = 7892, string proxyName = "专属静态ISP")
        {
            isOAuthPolling = true;
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    string reqBody = SerializeOAuthRequest(proxyPort, proxyName);
                    string res = SendApiPost("api/oauth/start", reqBody);
                    var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                    if (dict != null && dict.ContainsKey("url"))
                    {
                        string oauthUrl = dict["url"].ToString();
                        string oauthState = dict.ContainsKey("state") ? dict["state"].ToString() : "";

                        bool serverLaunched = dict.ContainsKey("browser") && dict["browser"] != null;
                        if (!serverLaunched)
                        {
                            Process.Start(new ProcessStartInfo(oauthUrl) { UseShellExecute = true });
                        }

                        if (!string.IsNullOrEmpty(oauthState))
                        {
                            PollOAuthStatus(oauthState);
                        }
                    }
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate { MessageBox.Show("发起 OAuth 登录失败: " + ex.Message); });
                }
            });
        }

        private void PollOAuthStatus(string oauthState)
        {
            isOAuthPolling = true;
            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    DateTime deadline = DateTime.Now.AddMinutes(10);
                    while (DateTime.Now < deadline)
                    {
                        Thread.Sleep(1500);
                        string res = SendApiGet("api/oauth/status?state=" + Uri.EscapeDataString(oauthState));
                        var dict = jsonSerializer.Deserialize<Dictionary<string, object>>(res);
                        if (dict != null && dict.ContainsKey("status"))
                        {
                            string st = dict["status"].ToString();
                            if (st == "ok")
                            {
                                try { SendApiPost("api/quota/refresh", "{}"); } catch { }
                                Dispatcher.Invoke((Action)delegate
                                {
                                    FetchDashboardData();
                                    ShowToast("🎉 Google 账号登录成功，额度已同步");
                                });
                                break;
                            }
                            else if (st == "error")
                            {
                                string errorMessage = dict.ContainsKey("error") && dict["error"] != null
                                    ? dict["error"].ToString() : "OAuth 登录失败，请在账号列表中检查登录与出口绑定状态";
                                Dispatcher.Invoke((Action)delegate
                                {
                                    FetchDashboardData();
                                    MessageBox.Show(errorMessage, "Google 账号登录需要确认", MessageBoxButton.OK, MessageBoxImage.Warning);
                                });
                                break;
                            }
                        }
                    }
                }
                catch { }
                finally
                {
                    isOAuthPolling = false;
                }
            });
        }

        private void RefreshQuota()
        {
            if (isQuotaRefreshing) return;
            isQuotaRefreshing = true;
            SetQuotaRefreshState(true);

            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    SendApiPost("api/quota/refresh", "{}", 20000);
                    Dispatcher.Invoke((Action)delegate
                    {
                        FetchDashboardData();
                        SetQuotaRefreshState(false);
                        ShowToast("✓ 账号额度已成功刷新同步");
                    });
                }
                catch (Exception ex)
                {
                    Dispatcher.Invoke((Action)delegate
                    {
                        SetQuotaRefreshState(false);
                        ShowToast("⚠️ 刷新额度失败: " + ex.Message);
                    });
                }
            });
        }

        private void SetQuotaRefreshState(bool refreshing)
        {
            isQuotaRefreshing = refreshing;
            if (btnRefreshQuota != null)
            {
                btnRefreshQuota.IsEnabled = !refreshing;
                btnRefreshQuota.Content = refreshing ? "🔄 刷新中..." : "刷新额度";
            }
            if (floatingHud != null)
            {
                floatingHud.SetRefreshing(refreshing);
            }
        }

        private const int SW_RESTORE = 9;

        private void SetClipboardTextWithRetry(string text)
        {
            Exception lastError = null;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    System.Windows.Clipboard.SetText(text);
                    return;
                }
                catch (Exception ex)
                {
                    lastError = ex;
                    Thread.Sleep(60);
                }
            }
            throw new Exception("无法写入剪贴板，请关闭占用剪贴板的程序后重试", lastError);
        }

        private void ClearClipboardIfUnchanged(string expectedText)
        {
            try
            {
                if (System.Windows.Clipboard.ContainsText() && System.Windows.Clipboard.GetText() == expectedText)
                {
                    System.Windows.Clipboard.Clear();
                }
            }
            catch { }
        }

        private bool FocusXiyouWindow()
        {
            string[] processNames = new string[] { "XiyouYun", "Bettbox" };
            foreach (string processName in processNames)
            {
                Process[] processes = Process.GetProcessesByName(processName);
                foreach (Process process in processes)
                {
                    try
                    {
                        if (process.MainWindowHandle == IntPtr.Zero) continue;
                        ShowWindow(process.MainWindowHandle, SW_RESTORE);
                        SetForegroundWindow(process.MainWindowHandle);
                        return true;
                    }
                    catch { }
                    finally { process.Dispose(); }
                }
            }
            return false;
        }

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
        private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
        private static extern uint RegisterWindowMessage(string lpString);

        [DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);

        private static void EnableRoundedWindow(Window window)
        {
            try
            {
                IntPtr hwnd = new WindowInteropHelper(window).Handle;
                int roundPreference = 2;
                DwmSetWindowAttribute(hwnd, 33, ref roundPreference, sizeof(int));
            }
            catch { }
        }

        private static readonly uint WM_SHOWME = RegisterWindowMessage("ANTIGRAVITY_CODEX_BRIDGE_ACTIVATE_WINDOW");
        private static Mutex singleInstanceMutex = null;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDPIAware();

        [DllImport("Shcore.dll", SetLastError = true)]
        private static extern int SetProcessDpiAwareness(int PROCESS_DPI_AWARENESS);

        private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        private static void EnableHighDpiAwareness()
        {
            try
            {
                if (SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                    return;
            }
            catch { }

            try
            {
                SetProcessDpiAwareness(1);
                return;
            }
            catch { }

            try
            {
                SetProcessDPIAware();
            }
            catch { }
        }

        [STAThread]
        public static void Main(string[] args)
        {
            EnableHighDpiAwareness();

            bool isSilent = false;
            if (args != null)
            {
                foreach (string a in args)
                {
                    if (a.Equals("--silent", StringComparison.OrdinalIgnoreCase) ||
                        a.Equals("--minimized", StringComparison.OrdinalIgnoreCase))
                    {
                        isSilent = true;
                        break;
                    }
                }
            }

            bool createdNew;
            singleInstanceMutex = new Mutex(true, "Global\\AntigravityBridgeCodex_ABC_Mutex", out createdNew);

            if (!createdNew)
            {
                PostMessage((IntPtr)0xFFFF, WM_SHOWME, IntPtr.Zero, IntPtr.Zero);
                IntPtr hWnd = FindWindow(null, "Antigravity Bridge Codex (ABC)");
                if (hWnd == IntPtr.Zero) hWnd = FindWindow(null, "AntigravityCodexBridge");
                if (hWnd != IntPtr.Zero)
                {
                    ShowWindow(hWnd, SW_RESTORE);
                    SetForegroundWindow(hWnd);
                }
                return;
            }

            System.Windows.Application app = new System.Windows.Application();
            app.ShutdownMode = ShutdownMode.OnExplicitShutdown;
            app.Run(new MainWindow(isSilent));

            GC.KeepAlive(singleInstanceMutex);
        }
    }
}
