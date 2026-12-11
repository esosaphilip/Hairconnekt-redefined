import {
  Entity, PrimaryGeneratedColumn, Column, CreateDateColumn,
  UpdateDateColumn, ManyToOne, JoinColumn, ManyToMany, JoinTable, Index,
  AfterLoad, AfterInsert, AfterUpdate,
} from 'typeorm';
import { User } from './user.entity';
import { Provider } from './provider.entity';
import { Service } from './service.entity';
import { Staff } from './staff.entity';

export enum BookingStatus {
  PENDING = 'PENDING',
  CONFIRMED = 'CONFIRMED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  NO_SHOW = 'NO_SHOW',
}

export enum PaymentStatus { PENDING = 'pending', PAID = 'paid' }
export enum CancelledBy { CLIENT = 'client', PROVIDER = 'provider', SYSTEM = 'system' }

@Entity('bookings')
@Index(['providerId', 'scheduledDate', 'scheduledTime'])
@Index(['clientId', 'status', 'scheduledDate'])
@Index(['providerId', 'status', 'scheduledDate'])
export class Booking {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', unique: true })
  bookingNumber: string; // HC-YYYYMMDD-XXXX format

  @Column({ type: 'uuid' })
  clientId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'clientId' })
  client: User;

  @Column({ type: 'uuid' })
  providerId: string;

  @ManyToOne(() => Provider)
  @JoinColumn({ name: 'providerId' })
  provider: Provider;

  @ManyToMany(() => Service)
  @JoinTable({
    name: 'booking_services',
    joinColumn: { name: 'bookingsId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'servicesId', referencedColumnName: 'id' },
  })
  services: Service[];

  @Column({ type: 'enum', enum: BookingStatus, default: BookingStatus.PENDING, enumName: 'booking_status_enum' })
  status: BookingStatus;

  @Column({ type: 'date' })
  scheduledDate: string;

  @Column({ type: 'time' })
  scheduledTime: string;

  @Column({ type: 'boolean', default: false })
  isMobile: boolean;

  /**
   * Assigned team member (spec 1.0.7 §1.5). NULL for all classic and old bookings.
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  staffId: string | null;

  @ManyToOne(() => Staff, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'staffId' })
  staff: Staff | null;

  /**
   * Set only when the client picked the person (spec 1.0.7 §1.5).
   */
  @Column({ type: 'uuid', nullable: true })
  requestedStaffId: string | null;

  @ManyToOne(() => Staff, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'requestedStaffId' })
  requestedStaff: Staff | null;

  /**
   * HAI-16 §B.7: when the booking last entered PENDING. The team request-expiry clock is
   * `coalesce(pendingSince, createdAt) + 24 h`, so a reschedule restarts it. NULL on every
   * pre-existing row and on classic bookings (the scheduler falls back to `createdAt`).
   */
  @Column({ type: 'timestamptz', nullable: true })
  pendingSince: Date | null;

  /**
   * HAI-18 §5: which team member was last e-mailed for which slot. NULL until the first
   * team e-mail went out. `staffEmailedDate`/`staffEmailedTime` are the *slot* that person
   * was told about — a later reschedule alone keeps them, so the next confirmation reads
   * as "verschoben". Used to decide between new/moved/reassigned/cancelled.
   */
  @Column({ type: 'uuid', nullable: true })
  staffEmailedStaffId: string | null;

  @Column({ type: 'date', nullable: true })
  staffEmailedDate: string | null;

  @Column({ type: 'time', nullable: true })
  staffEmailedTime: string | null;

  @Column({ type: 'varchar', nullable: true, length: 500 })
  clientNotes: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  totalPrice: number;

  @Column({ type: 'varchar', default: 'CASH' })
  paymentMethod: string;

  @Column({ type: 'enum', enum: PaymentStatus, default: PaymentStatus.PENDING, enumName: 'payment_status_enum' })
  paymentStatus: PaymentStatus;

  @Column({ type: 'decimal', precision: 5, scale: 2, default: 0 })
  platformFeePercent: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  platformFeeAmount: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  providerPayout: number;

  // Address snapshot — NOT a FK. Preserved if client deletes address.
  @Column({ type: 'varchar', nullable: true })
  addressStreet: string;

  @Column({ type: 'varchar', nullable: true })
  addressHouseNumber: string;

  @Column({ type: 'varchar', nullable: true })
  addressCity: string;

  @Column({ type: 'varchar', nullable: true })
  addressPostalCode: string;

  @Column({ type: 'enum', enum: CancelledBy, nullable: true, enumName: 'cancelled_by_enum' })
  cancelledBy: CancelledBy;

  @Column({ type: 'varchar', nullable: true })
  cancellationReason: string;

  @Column({ type: 'timestamp', nullable: true })
  @Index()
  cancelledAt: Date;

  @Column({ type: 'boolean', default: false })
  notificationsPending: boolean;

  @Column({ type: 'text', nullable: true })
  notificationsError: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  address?: {
    street: string;
    houseNumber: string;
    city: string;
    postalCode: string;
  } | null;

  @AfterLoad()
  @AfterInsert()
  @AfterUpdate()
  populateAddress() {
    if (this.addressStreet || this.addressHouseNumber || this.addressCity || this.addressPostalCode) {
      this.address = {
        street: this.addressStreet || '',
        houseNumber: this.addressHouseNumber || '',
        city: this.addressCity || '',
        postalCode: this.addressPostalCode || '',
      };
    } else {
      this.address = null;
    }
  }

  toJSON() {
    this.populateAddress();
    return { ...this };
  }
}

